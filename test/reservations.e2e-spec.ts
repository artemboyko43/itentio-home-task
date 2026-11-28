import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { config as loadDotenv } from 'dotenv';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { loadEnv } from '../src/config/env';
import { FX_AS_OF, seedFxRates } from '../src/infrastructure/fx/fx-seed';
import { PrismaService } from '../src/infrastructure/persistence/prisma.service';
import { mintDevToken } from '../src/interfaces/http/auth/mint-dev-token';

loadDotenv({ quiet: true });
process.env.KAFKA_ENABLED = 'false';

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

    const metrics = await request(http)
      .get('/metrics')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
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

  it('says a released invoice was reserved before', async () => {
    const programId = await createProgram(http, token, '100000');
    const first = await reserve(
      http,
      token,
      programId,
      invoice('INV-REUSE', '1000', 'USD'),
      'reuse-reserve-01',
    ).expect(201);
    await releaseReservation(
      http,
      token,
      (first.body as { id: string }).id,
      'reuse-release-01',
    ).expect(200);

    const again = await reserve(
      http,
      token,
      programId,
      invoice('INV-REUSE', '1000', 'USD'),
      'reuse-reserve-02',
    ).expect(409);
    expect(again.body).toMatchObject({
      code: 'INVOICE_ALREADY_RESERVED',
      detail: expect.stringMatching(/was already reserved/) as unknown,
    });
  });

  it('replays the same key and body without a second ledger row', async () => {
    const programId = await createProgram(http, token, '100000');
    const before = reservedMetric(await metricsText(http, token));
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
    expect(reservedMetric(await metricsText(http, token)) - before).toBe(1);
  });

  it('treats a zero-padded amount as the same request', async () => {
    const programId = await createProgram(http, token, '100000');
    const first = await reserve(
      http,
      token,
      programId,
      invoice('INV-PADDED', '04000', 'USD'),
      'padded-key-01',
    ).expect(201);
    const second = await reserve(
      http,
      token,
      programId,
      invoice('INV-PADDED', '4000', 'USD'),
      'padded-key-01',
    ).expect(201);

    expect(second.body).toEqual(first.body);
    expect(
      await prisma.capacityLedgerEntry.count({
        where: { programId, type: 'RESERVE' },
      }),
    ).toBe(1);
  });

  it('replays a saved reserve after its FX pair is gone', async () => {
    const programId = await createProgram(http, token, '1000000000');
    const body = invoice('INV-FX-GONE', '10000', 'EUR');
    const first = await reserve(
      http,
      token,
      programId,
      body,
      'fx-gone-key-01',
    ).expect(201);

    await prisma.fxRate.delete({
      where: {
        baseCurrency_quoteCurrency: {
          baseCurrency: 'EUR',
          quoteCurrency: 'USD',
        },
      },
    });
    try {
      const replay = await reserve(
        http,
        token,
        programId,
        body,
        'fx-gone-key-01',
      ).expect(201);
      expect(replay.body).toEqual(first.body);
    } finally {
      await seedFxRates(prisma);
    }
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

    const metrics = await request(http)
      .get('/metrics')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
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

  it('reserves yen using the currency exponents', async () => {
    const programId = await createProgram(http, token, '1000000000');
    const reserved = await request(http)
      .post(`/v1/programs/${programId}/reservations`)
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'jpy-reserve-01')
      .send({
        externalInvoiceId: 'INV-JPY',
        sourceAmountMinor: '1000000',
        sourceCurrency: 'JPY',
      })
      .expect(201);

    expect(reserved.body).toMatchObject({
      sourceAmountMinor: '1000000',
      sourceCurrency: 'JPY',
      programAmountMinor: '670000',
      fxRate: '0.006700000000',
      availableMinor: '999330000',
    });
  });

  it('inverts the yen rate onto a yen program', async () => {
    const programId = await createProgram(http, token, '10000000', 'JPY');
    const reserved = await request(http)
      .post(`/v1/programs/${programId}/reservations`)
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'usd-on-jpy-01')
      .send({
        externalInvoiceId: 'INV-USD',
        sourceAmountMinor: '670000',
        sourceCurrency: 'USD',
      })
      .expect(201);

    expect(reserved.body).toMatchObject({
      sourceAmountMinor: '670000',
      sourceCurrency: 'USD',
      programAmountMinor: '1000000',
      programCurrency: 'JPY',
      availableMinor: '9000000',
    });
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

  it('releases the stored EUR amount and ignores a second release', async () => {
    const programId = await createProgram(http, token, '1000000000');
    const reserved = await reserve(
      http,
      token,
      programId,
      invoice('INV-2026-0001', '10000', 'EUR'),
      'release-eur-key',
    ).expect(201);
    const reservationId = (reserved.body as { id: string }).id;
    const before = await prisma.reservation.findUniqueOrThrow({
      where: { id: reservationId },
    });

    const released = await releaseReservation(
      http,
      token,
      reservationId,
      'release-eur-001',
    ).expect(200);
    expect(released.body).toMatchObject({
      id: reservationId,
      status: 'RELEASED',
      programAmountMinor: '10855',
      sourceAmountMinor: '10000',
      sourceCurrency: 'EUR',
      fxRate: '1.085500000000',
      fxAsOf: before.fxAsOf.toISOString(),
      availableMinor: '1000000000',
    });
    expect((released.body as { releasedAt: string | null }).releasedAt).toEqual(
      expect.any(String),
    );

    const after = await prisma.reservation.findUniqueOrThrow({
      where: { id: reservationId },
    });
    expect(after.programAmountMinor).toBe(before.programAmountMinor);
    expect(after.fxNumerator).toBe(before.fxNumerator);
    expect(after.fxDenominator).toBe(before.fxDenominator);
    expect(after.fxAsOf.toISOString()).toBe(before.fxAsOf.toISOString());
    expect(after.sourceAmountMinor).toBe(before.sourceAmountMinor);
    const program = await prisma.program.findUniqueOrThrow({
      where: { id: programId },
    });
    expect(program.reservedMinor).toBe(0n);

    const ledger = await prisma.capacityLedgerEntry.findMany({
      where: { programId, type: 'RELEASE' },
    });
    expect(ledger).toHaveLength(1);
    expect(ledger[0]?.reservedDeltaMinor).toBe(-10855n);
    expect(ledger[0]?.reservedAfterMinor).toBe(0n);

    const again = await releaseReservation(
      http,
      token,
      reservationId,
      'release-eur-002',
    ).expect(200);
    expect(again.body).toMatchObject({
      status: 'RELEASED',
      availableMinor: '1000000000',
    });
    expect(
      await prisma.capacityLedgerEntry.count({
        where: { programId, type: 'RELEASE' },
      }),
    ).toBe(1);

    const replay = await releaseReservation(
      http,
      token,
      reservationId,
      'release-eur-001',
    ).expect(200);
    expect(replay.body).toEqual(released.body);

    const reservedAgain = await reserve(
      http,
      token,
      programId,
      invoice('INV-2026-0001', '10000', 'EUR'),
      'release-eur-rebook',
    ).expect(409);
    expect(reservedAgain.body).toMatchObject({
      code: 'INVOICE_ALREADY_RESERVED',
    });
  });

  it('releases a reservation while the program is suspended', async () => {
    const programId = await createProgram(http, token, '100000');
    const reserved = await reserve(
      http,
      token,
      programId,
      invoice('INV-SUSPEND-REL', '1000', 'USD'),
      'suspend-release-key',
    ).expect(201);
    await prisma.program.update({
      where: { id: programId },
      data: { status: 'SUSPENDED' },
    });

    const released = await releaseReservation(
      http,
      token,
      (reserved.body as { id: string }).id,
      'suspend-release-out',
    ).expect(200);
    expect(released.body).toMatchObject({
      status: 'RELEASED',
      availableMinor: '100000',
    });
  });

  it('returns 500 when a release would drive reserved capacity below zero', async () => {
    const programId = await createProgram(http, token, '100000');
    const reserved = await reserve(
      http,
      token,
      programId,
      invoice('INV-DRIFT', '1000', 'USD'),
      'drift-reserve-key',
    ).expect(201);
    await prisma.program.update({
      where: { id: programId },
      data: { reservedMinor: 0n },
    });

    const failed = await releaseReservation(
      http,
      token,
      (reserved.body as { id: string }).id,
      'drift-release-key',
    ).expect(500);
    expect(failed.body).toMatchObject({
      code: 'INTERNAL',
      detail: 'The server could not complete the request.',
    });
    const row = await prisma.reservation.findUniqueOrThrow({
      where: { id: (reserved.body as { id: string }).id },
    });
    expect(row.status).toBe('ACTIVE');
    expect(
      await prisma.capacityLedgerEntry.count({
        where: { programId, type: 'RELEASE' },
      }),
    ).toBe(0);
  });

  it('pages reservations without duplicates or gaps', async () => {
    const programId = await createProgram(http, token, '1000000');
    const created: string[] = [];
    for (const name of ['INV-A', 'INV-B', 'INV-C']) {
      const response = await reserve(
        http,
        token,
        programId,
        invoice(name, '1000', 'USD'),
        `page-${name}`,
      ).expect(201);
      created.push((response.body as { id: string }).id);
    }
    await prisma.$executeRaw`
      UPDATE reservations
      SET created_at = TIMESTAMPTZ '2026-11-26 13:00:00.123456+00'
      WHERE program_id = CAST(${programId} AS uuid)
    `;

    const first = await request(http)
      .get(`/v1/programs/${programId}/reservations`)
      .query({ limit: 2 })
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    const firstPage = first.body as {
      data: { id: string }[];
      nextCursor: string | null;
    };
    expect(firstPage.data).toHaveLength(2);
    expect(firstPage.nextCursor).toEqual(expect.any(String));

    const second = await request(http)
      .get(`/v1/programs/${programId}/reservations`)
      .query({ limit: 2, cursor: firstPage.nextCursor })
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    const secondPage = second.body as {
      data: { id: string }[];
      nextCursor: string | null;
    };
    expect(secondPage.data).toHaveLength(1);
    expect(secondPage.nextCursor).toBeNull();

    const seen = [...firstPage.data, ...secondPage.data].map((row) => row.id);
    expect(new Set(seen).size).toBe(3);
    expect([...seen].sort()).toEqual([...created].sort());

    const stored = await prisma.$queryRaw<{ id: string }[]>`
      SELECT id
      FROM reservations
      WHERE program_id = CAST(${programId} AS uuid)
      ORDER BY created_at DESC, id DESC
    `;
    expect(seen).toEqual(stored.map((row) => row.id));

    await releaseReservation(
      http,
      token,
      seen[0] ?? '',
      'page-release-one',
    ).expect(200);
    const releasedOnly = await request(http)
      .get(`/v1/programs/${programId}/reservations`)
      .query({ status: 'RELEASED' })
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(releasedOnly.body).toMatchObject({
      data: [{ id: seen[0] }],
      nextCursor: null,
    });
    const activeOnly = await request(http)
      .get(`/v1/programs/${programId}/reservations`)
      .query({ status: 'ACTIVE', limit: 10 })
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    const activeIds = (activeOnly.body as { data: { id: string }[] }).data.map(
      (row) => row.id,
    );
    expect(activeIds.sort()).toEqual(seen.slice(1).sort());

    const invalid = await request(http)
      .get(`/v1/programs/${programId}/reservations`)
      .query({ cursor: 'not-a-cursor' })
      .set('Authorization', `Bearer ${token}`)
      .expect(400);
    expect(invalid.body).toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('filters the reservation list by status', async () => {
    const programId = await createProgram(http, token, '100000');
    const kept = await reserve(
      http,
      token,
      programId,
      invoice('INV-KEPT', '1000', 'USD'),
      'filter-kept-01',
    ).expect(201);
    const gone = await reserve(
      http,
      token,
      programId,
      invoice('INV-GONE', '2000', 'USD'),
      'filter-gone-01',
    ).expect(201);
    await releaseReservation(
      http,
      token,
      (gone.body as { id: string }).id,
      'filter-release-01',
    ).expect(200);

    const list = async (query: string): Promise<string[]> => {
      const response = await request(http)
        .get(`/v1/programs/${programId}/reservations${query}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      return (response.body as { data: { externalInvoiceId: string }[] }).data
        .map((row) => row.externalInvoiceId)
        .sort();
    };

    expect(await list('?status=ACTIVE')).toEqual(['INV-KEPT']);
    expect(await list('?status=RELEASED')).toEqual(['INV-GONE']);
    expect(await list('')).toEqual(['INV-GONE', 'INV-KEPT']);
    expect((kept.body as { status: string }).status).toBe('ACTIVE');

    const invalid = await request(http)
      .get(`/v1/programs/${programId}/reservations?status=OPEN`)
      .set('Authorization', `Bearer ${token}`)
      .expect(400);
    expect(invalid.body).toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('refuses to update or delete a ledger row', async () => {
    const programId = await createProgram(http, token, '100000');
    await reserve(
      http,
      token,
      programId,
      invoice('INV-LEDGER', '1000', 'USD'),
      'append-only-01',
    ).expect(201);
    const before = await prisma.capacityLedgerEntry.findMany({
      where: { programId },
      orderBy: { seq: 'asc' },
    });
    expect(before).toHaveLength(2);

    await expect(
      prisma.$executeRaw`
        UPDATE capacity_ledger_entries
        SET reserved_delta_minor = 0
        WHERE program_id = CAST(${programId} AS uuid)
      `,
    ).rejects.toThrow(/append-only/);
    await expect(
      prisma.$executeRaw`
        DELETE FROM capacity_ledger_entries
        WHERE program_id = CAST(${programId} AS uuid)
      `,
    ).rejects.toThrow(/append-only/);
    await expect(
      prisma.capacityLedgerEntry.deleteMany({ where: { programId } }),
    ).rejects.toThrow(/append-only/);

    const after = await prisma.capacityLedgerEntry.findMany({
      where: { programId },
      orderBy: { seq: 'asc' },
    });
    expect(after).toEqual(before);
  });

  it('lists the reserve and the release newest first', async () => {
    const programId = await createProgram(http, token, '1000000000');
    const created = await reserve(
      http,
      token,
      programId,
      invoice('INV-2026-0001', '10000', 'EUR'),
      'ledger-reserve-key',
    ).expect(201);
    const reservationId = (created.body as { id: string }).id;
    await releaseReservation(
      http,
      token,
      reservationId,
      'ledger-release-key',
    ).expect(200);

    const page = await request(http)
      .get(`/v1/programs/${programId}/ledger`)
      .query({ limit: 2 })
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(page.body).toMatchObject({
      data: [
        {
          type: 'RELEASE',
          reservationId,
          reservedDeltaMinor: '-10855',
          reservedAfterMinor: '0',
          limitAfterMinor: '1000000000',
          actorSubject: 'dev-user',
        },
        {
          type: 'RESERVE',
          reservationId,
          reservedDeltaMinor: '10855',
          reservedAfterMinor: '10855',
          limitAfterMinor: '1000000000',
          actorSubject: 'dev-user',
        },
      ],
    });
    const nextCursor = (page.body as { nextCursor: string | null }).nextCursor;
    expect(typeof nextCursor).toBe('string');

    const older = await request(http)
      .get(`/v1/programs/${programId}/ledger`)
      .query({ cursor: nextCursor })
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(older.body).toMatchObject({
      data: [
        {
          type: 'LIMIT_SET',
          reservationId: null,
          reservedDeltaMinor: '0',
          reservedAfterMinor: '0',
          limitAfterMinor: '1000000000',
        },
      ],
      nextCursor: null,
    });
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

function releaseReservation(
  http: App,
  token: string,
  reservationId: string,
  key: string,
): request.Test {
  return request(http)
    .post(`/v1/reservations/${reservationId}/release`)
    .set('Authorization', `Bearer ${token}`)
    .set('Idempotency-Key', key)
    .send({});
}

async function metricsText(http: App, token: string): Promise<string> {
  const response = await request(http)
    .get('/metrics')
    .set('Authorization', `Bearer ${token}`)
    .expect(200);
  return response.text;
}

function reservedMetric(text: string): number {
  const match = text.match(
    /capacity_reservations_total\{result="reserved"\} (\d+(?:\.\d+)?)/,
  );
  return match ? Number(match[1]) : 0;
}

function withConnectionLimit(url: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set('connection_limit', '25');
  return parsed.toString();
}
