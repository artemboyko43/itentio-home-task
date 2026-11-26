import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { config as loadDotenv } from 'dotenv';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { loadEnv } from '../src/config/env';
import { FX_AS_OF, seedFxRates } from '../src/fx/fx-seed';
import { PrismaService } from '../src/prisma/prisma.service';
import { mintDevToken } from '../src/common/auth/mint-dev-token';

loadDotenv({ quiet: true });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error('DATABASE_URL is required for e2e tests');
}
process.env.DATABASE_URL = withConnectionLimit(databaseUrl);
const env = loadEnv();

describe('reservations (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let token: string;
  let http: App;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app, env);
    await app.init();
    prisma = app.get(PrismaService);
    await seedFxRates(prisma);
    token = mintDevToken(process.env);
    http = app.getHttpServer() as App;
  });

  beforeEach(async () => {
    await prisma.$executeRawUnsafe(
      `TRUNCATE programs, reservations, capacity_ledger_entries,
              idempotency_records, inbox_messages RESTART IDENTITY CASCADE`,
    );
  });

  afterAll(async () => {
    await app.close();
  });

  it('reserves same-currency capacity and reports the reservation', async () => {
    const programId = await createProgram(http, token, '100000');

    const created = await reserve(
      http,
      token,
      programId,
      invoice('INV-USD', '25000', 'USD'),
      'same-currency-key',
    ).expect(201);

    expect(created.body).toMatchObject({
      programId,
      externalInvoiceId: 'INV-USD',
      status: 'ACTIVE',
      origin: 'API',
      sourceAmountMinor: '25000',
      sourceCurrency: 'USD',
      programAmountMinor: '25000',
      programCurrency: 'USD',
      fxRate: '1.000000000000',
      releasedAt: null,
      availableMinor: '75000',
    });
    const body = created.body as { id: string };

    await request(http)
      .get(`/v1/reservations/${body.id}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200)
      .expect(created.body);

    const availability = await request(http)
      .get(`/v1/programs/${programId}/availability`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(availability.body).toMatchObject({
      reservedMinor: '25000',
      availableMinor: '75000',
    });

    const ledger = await prisma.capacityLedgerEntry.findMany({
      where: { programId, type: 'RESERVE' },
    });
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({
      reservedDeltaMinor: 25000n,
      reservedAfterMinor: 25000n,
      actorSubject: 'dev-user',
    });

    const metrics = await request(http).get('/metrics').expect(200);
    expect(metrics.text).toContain('capacity_reservations_total');
    expect(metrics.text).toContain('result="reserved"');
    expect(metrics.text).toContain('capacity_reserve_duration_seconds');
  });

  it('reserves 10000 EUR as 10855 USD and stores the FX numerator', async () => {
    const programId = await createProgram(http, token, '1000000000');
    const created = await reserve(
      http,
      token,
      programId,
      invoice('INV-2026-0001', '10000', 'EUR'),
      'eur-usd-key-01',
    ).expect(201);

    expect(created.body).toMatchObject({
      sourceAmountMinor: '10000',
      sourceCurrency: 'EUR',
      programAmountMinor: '10855',
      programCurrency: 'USD',
      fxRate: '1.085500000000',
      fxAsOf: FX_AS_OF.toISOString(),
      availableMinor: '999989145',
    });

    const rows = await prisma.reservation.findMany({ where: { programId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      programAmountMinor: 10855n,
      fxNumerator: 1_085_500_000_000n,
      fxDenominator: 1_000_000_000_000n,
    });
    const ledger = await prisma.capacityLedgerEntry.findMany({
      where: { programId, type: 'RESERVE' },
    });
    expect(ledger).toHaveLength(1);
    expect(ledger[0]?.reservedDeltaMinor).toBe(10855n);
  });

  it('inverts the stored EUR/USD rate for a USD invoice on an EUR program', async () => {
    const programId = await createProgram(http, token, '100000', 'EUR');
    const created = await reserve(
      http,
      token,
      programId,
      invoice('INV-USD-ON-EUR', '10855', 'USD'),
      'inverse-rate-key',
    ).expect(201);

    expect(created.body).toMatchObject({ programAmountMinor: '10000' });
    const row = await prisma.reservation.findFirstOrThrow({
      where: { programId },
    });
    expect(row.fxNumerator).toBe(1_000_000_000_000n);
    expect(row.fxDenominator).toBe(1_085_500_000_000n);
  });

  it('rejects a second reserve of the same invoice', async () => {
    const programId = await createProgram(http, token, '100000');
    await reserve(
      http,
      token,
      programId,
      invoice('INV-ONCE', '1000', 'USD'),
      'invoice-once-key',
    ).expect(201);

    const again = await reserve(
      http,
      token,
      programId,
      invoice('INV-ONCE', '1000', 'USD'),
      'invoice-once-other',
    ).expect(409);
    expect(again.body).toMatchObject({ code: 'INVOICE_ALREADY_RESERVED' });
    expect(await prisma.reservation.count()).toBe(1);
  });

  it('replays the same key and body without a second ledger row', async () => {
    const programId = await createProgram(http, token, '100000');
    const body = invoice('INV-REPLAY', '4000', 'USD');
    const first = await reserve(
      http,
      token,
      programId,
      body,
      'replay-key-01',
    ).expect(201);
    const second = await reserve(
      http,
      token,
      programId,
      body,
      'replay-key-01',
    ).expect(201);

    expect(second.body).toEqual(first.body);
    expect(await prisma.reservation.count()).toBe(1);
    expect(
      await prisma.capacityLedgerEntry.count({
        where: { programId, type: 'RESERVE' },
      }),
    ).toBe(1);
  });

  it('rejects the same key when the body changes', async () => {
    const programId = await createProgram(http, token, '100000');
    const first = await reserve(
      http,
      token,
      programId,
      invoice('INV-HASH', '4000', 'USD'),
      'hash-key-0001',
    ).expect(201);

    const conflict = await reserve(
      http,
      token,
      programId,
      invoice('INV-HASH', '5000', 'USD'),
      'hash-key-0001',
    ).expect(409);
    expect(conflict.body).toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    expect(await prisma.reservation.count()).toBe(1);
    const stored = await prisma.reservation.findFirstOrThrow();
    expect(stored.programAmountMinor).toBe(4000n);
    expect(
      (first.body as { programAmountMinor: string }).programAmountMinor,
    ).toBe('4000');
  });

  it('rejects a reserve larger than availability and leaves the total unchanged', async () => {
    const programId = await createProgram(http, token, '1000');
    const denied = await reserve(
      http,
      token,
      programId,
      invoice('INV-TOO-BIG', '1001', 'USD'),
      'too-big-key-01',
    ).expect(409);
    expect(denied.body).toMatchObject({ code: 'INSUFFICIENT_CAPACITY' });

    const program = await prisma.program.findUniqueOrThrow({
      where: { id: programId },
    });
    expect(program.reservedMinor).toBe(0n);
    expect(await prisma.reservation.count()).toBe(0);
    expect(await prisma.idempotencyRecord.count()).toBe(0);

    const metrics = await request(http).get('/metrics').expect(200);
    expect(metrics.text).toContain('result="insufficient"');
  });

  it('fills the limit with ten of fifty parallel reserves', async () => {
    const programId = await createProgram(http, token, '1000000');
    const results = await Promise.all(
      Array.from({ length: 50 }, (_, index) => {
        const suffix = index.toString().padStart(2, '0');
        return reserve(
          http,
          token,
          programId,
          invoice(`INV-${suffix}`, '100000', 'USD'),
          `fill-key-${suffix}`,
        );
      }),
    );

    const reserved = results.filter((result) => result.status === 201);
    const denied = results.filter(
      (result) =>
        result.status === 409 &&
        (result.body as { code?: string }).code === 'INSUFFICIENT_CAPACITY',
    );
    expect(reserved).toHaveLength(10);
    expect(denied).toHaveLength(40);

    const program = await prisma.program.findUniqueOrThrow({
      where: { id: programId },
    });
    const active = await prisma.reservation.findMany({
      where: { programId, status: 'ACTIVE' },
    });
    const sum = active.reduce(
      (total, row) => total + row.programAmountMinor,
      0n,
    );
    expect(program.reservedMinor).toBe(1_000_000n);
    expect(sum).toBe(program.reservedMinor);
  }, 30_000);

  it('returns one reservation id for a replay storm', async () => {
    const programId = await createProgram(http, token, '1000000');
    const body = invoice('INV-STORM', '1000', 'USD');
    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        reserve(http, token, programId, body, 'storm-key-01'),
      ),
    );

    expect(results.every((result) => result.status === 201)).toBe(true);
    const ids = results.map((result) => (result.body as { id: string }).id);
    expect(new Set(ids).size).toBe(1);
    expect(await prisma.reservation.count({ where: { programId } })).toBe(1);
    expect(
      await prisma.capacityLedgerEntry.count({
        where: { programId, type: 'RESERVE' },
      }),
    ).toBe(1);
  });

  it('writes nothing when the FX pair is missing', async () => {
    const programId = await createProgram(http, token, '100000');
    const missing = await reserve(
      http,
      token,
      programId,
      invoice('INV-KWD', '1000', 'KWD'),
      'missing-fx-key',
    ).expect(422);
    expect(missing.body).toMatchObject({ code: 'FX_RATE_UNAVAILABLE' });
    expect(await prisma.reservation.count()).toBe(0);
    expect(await prisma.idempotencyRecord.count()).toBe(0);
    const program = await prisma.program.findUniqueOrThrow({
      where: { id: programId },
    });
    expect(program.reservedMinor).toBe(0n);
  });

  it('quotes an indicative conversion without reserving capacity', async () => {
    const programId = await createProgram(http, token, '1000000000');
    const quoted = await request(http)
      .post(`/v1/programs/${programId}/quote`)
      .set('Authorization', `Bearer ${token}`)
      .send({ sourceAmountMinor: '10000', sourceCurrency: 'EUR' })
      .expect(200);

    expect(quoted.body).toEqual({
      indicative: true,
      programId,
      programCurrency: 'USD',
      sourceAmountMinor: '10000',
      sourceCurrency: 'EUR',
      programAmountMinor: '10855',
      fxRate: '1.085500000000',
      fxAsOf: FX_AS_OF.toISOString(),
      availableMinor: '1000000000',
      sufficient: true,
    });

    const tooBig = await request(http)
      .post(`/v1/programs/${programId}/quote`)
      .set('Authorization', `Bearer ${token}`)
      .send({ sourceAmountMinor: '100000000000', sourceCurrency: 'USD' })
      .expect(200);
    expect(tooBig.body).toMatchObject({ indicative: true, sufficient: false });

    const program = await prisma.program.findUniqueOrThrow({
      where: { id: programId },
    });
    expect(program.reservedMinor).toBe(0n);
    expect(await prisma.reservation.count()).toBe(0);
  });

  it('rejects a numeric reserve amount and a zero amount', async () => {
    const programId = await createProgram(http, token, '100000');
    const numeric = await reserve(
      http,
      token,
      programId,
      {
        externalInvoiceId: 'INV-NUM',
        sourceAmountMinor: 10000,
        sourceCurrency: 'USD',
      },
      'numeric-amount-key',
    ).expect(400);
    expect(numeric.body).toMatchObject({ code: 'VALIDATION_ERROR' });

    const zero = await reserve(
      http,
      token,
      programId,
      invoice('INV-ZERO', '0', 'USD'),
      'zero-amount-key-1',
    ).expect(400);
    expect(zero.body).toMatchObject({ code: 'VALIDATION_ERROR' });

    const missingKey = await request(http)
      .post(`/v1/programs/${programId}/reservations`)
      .set('Authorization', `Bearer ${token}`)
      .send(invoice('INV-NO-KEY', '1000', 'USD'))
      .expect(400);
    expect(missingKey.body).toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(await prisma.reservation.count()).toBe(0);
  });

  it('rejects reserve and quote while the program is suspended', async () => {
    const programId = await createProgram(http, token, '100000');
    await prisma.program.update({
      where: { id: programId },
      data: { status: 'SUSPENDED' },
    });

    const denied = await reserve(
      http,
      token,
      programId,
      invoice('INV-SUSPENDED', '1000', 'USD'),
      'suspended-key-01',
    ).expect(409);
    expect(denied.body).toMatchObject({ code: 'PROGRAM_NOT_ACTIVE' });

    const quoted = await request(http)
      .post(`/v1/programs/${programId}/quote`)
      .set('Authorization', `Bearer ${token}`)
      .send({ sourceAmountMinor: '1000', sourceCurrency: 'USD' })
      .expect(409);
    expect(quoted.body).toMatchObject({ code: 'PROGRAM_NOT_ACTIVE' });
    expect(await prisma.reservation.count()).toBe(0);
  });
});

function invoice(
  externalInvoiceId: string,
  sourceAmountMinor: string | number,
  sourceCurrency: string,
): {
  externalInvoiceId: string;
  sourceAmountMinor: string | number;
  sourceCurrency: string;
} {
  return { externalInvoiceId, sourceAmountMinor, sourceCurrency };
}

async function createProgram(
  http: App,
  token: string,
  creditLimitMinor: string,
  currency = 'USD',
): Promise<string> {
  const response = await request(http)
    .post('/v1/programs')
    .set('Authorization', `Bearer ${token}`)
    .send({
      name: 'EU Supply Chain 2026',
      currency,
      creditLimitMinor,
    })
    .expect(201);
  return (response.body as { id: string }).id;
}

function reserve(
  http: App,
  token: string,
  programId: string,
  body: {
    externalInvoiceId: string;
    sourceAmountMinor: string | number;
    sourceCurrency: string;
  },
  key: string,
): request.Test {
  return request(http)
    .post(`/v1/programs/${programId}/reservations`)
    .set('Authorization', `Bearer ${token}`)
    .set('Idempotency-Key', key)
    .send(body);
}

function withConnectionLimit(url: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set('connection_limit', '25');
  return parsed.toString();
}
