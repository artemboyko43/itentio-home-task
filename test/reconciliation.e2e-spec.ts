import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { config as loadDotenv } from 'dotenv';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { mintDevToken } from '../src/common/auth/mint-dev-token';
import { RATE_SCALE } from '../src/common/money/money';
import { loadEnv } from '../src/config/env';
import { CLOCK } from '../src/capacity/clock';
import { PrismaService } from '../src/prisma/prisma.service';
import type { DlqMessage } from '../src/treasury/dlq-publisher';
import { DLQ_PUBLISHER } from '../src/treasury/dlq-publisher';
import { RECONCILIATION_TOPIC } from '../src/treasury/treasury-handler';
import { TreasuryConsumer } from '../src/treasury/treasury.consumer';
import { TreasuryHandler } from '../src/treasury/treasury-handler';

loadDotenv({ quiet: true });
process.env.KAFKA_ENABLED = 'false';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error('DATABASE_URL is required for e2e tests');
}
process.env.DATABASE_URL = withConnectionLimit(databaseUrl);
const env = loadEnv();

const T0 = new Date('2026-11-26T10:00:00.000Z');
const T1 = new Date('2026-11-26T10:01:00.000Z');
const T2 = new Date('2026-11-26T10:02:00.000Z');
const T3 = new Date('2026-11-26T10:03:00.000Z');
const T4 = new Date('2026-11-26T10:04:00.000Z');
const T5 = new Date('2026-11-26T10:05:00.000Z');
const UPDATES = 'treasury.capacity.updates';

describe('treasury snapshots (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let handler: TreasuryHandler;
  let consumer: TreasuryConsumer;
  let token: string;
  let http: App;
  let now = T1;
  const published: DlqMessage[] = [];

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(CLOCK)
      .useValue(() => now)
      .overrideProvider(DLQ_PUBLISHER)
      .useValue({
        publish: (message: DlqMessage) => {
          published.push(message);
          return Promise.resolve();
        },
      })
      .compile();
    app = moduleRef.createNestApplication();
    configureApp(app, env);
    await app.init();
    prisma = app.get(PrismaService);
    handler = app.get(TreasuryHandler);
    consumer = app.get(TreasuryConsumer);
    token = mintDevToken(process.env);
    http = app.getHttpServer() as App;
  });

  beforeEach(async () => {
    published.length = 0;
    now = T1;
    await prisma.$executeRawUnsafe(
      `TRUNCATE programs, reservations, capacity_ledger_entries,
              idempotency_records, inbox_messages RESTART IDENTITY CASCADE`,
    );
  });

  afterAll(async () => {
    await app.close();
  });

  it('keeps in-flight reserves and applies later snapshots from asOf', async () => {
    const programId = await createProgram(http, token, '100');
    await reserve(http, token, programId, 'A', '30', 'story-reserve').expect(
      201,
    );

    const inFlight = randomUUID();
    await handler.handle(
      snapshot({
        eventId: inFlight,
        programId,
        sequence: '1',
        asOf: T0,
        creditLimitMinor: '100',
        limitSequence: '1',
        reservations: [],
      }),
      RECONCILIATION_TOPIC,
    );
    expect(await reservedTotal(prisma, programId)).toBe(30n);
    expect(await reservationStatus(prisma, programId, 'A')).toBe('ACTIVE');

    const matched = randomUUID();
    await handler.handle(
      snapshot({
        eventId: matched,
        programId,
        sequence: '2',
        asOf: T2,
        creditLimitMinor: '80',
        limitSequence: '2',
        reservations: [{ externalInvoiceId: 'A', programAmountMinor: '30' }],
      }),
      RECONCILIATION_TOPIC,
    );
    const availability = await request(http)
      .get(`/v1/programs/${programId}/availability`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(availability.body).toMatchObject({
      creditLimitMinor: '80',
      reservedMinor: '30',
      availableMinor: '50',
    });

    now = T4;
    await releaseReservation(http, token, programId, 'story-release');
    expect(await reservedTotal(prisma, programId)).toBe(0n);
    const released = await prisma.reservation.findFirstOrThrow({
      where: { programId, externalInvoiceId: 'A' },
    });
    expect(released.releasedAt?.getTime()).toBe(T4.getTime());

    expect(
      await handler.handle(
        snapshot({
          eventId: matched,
          programId,
          sequence: '2',
          asOf: T2,
          creditLimitMinor: '80',
          limitSequence: '2',
          reservations: [{ externalInvoiceId: 'A', programAmountMinor: '30' }],
        }),
        RECONCILIATION_TOPIC,
      ),
    ).toBe('duplicate');
    expect(await reservedTotal(prisma, programId)).toBe(0n);

    await handler.handle(
      snapshot({
        programId,
        sequence: '3',
        asOf: T3,
        creditLimitMinor: '80',
        limitSequence: '3',
        reservations: [{ externalInvoiceId: 'A', programAmountMinor: '30' }],
      }),
      RECONCILIATION_TOPIC,
    );
    expect(await reservationStatus(prisma, programId, 'A')).toBe('RELEASED');
    expect(await reservedTotal(prisma, programId)).toBe(0n);

    await handler.handle(
      snapshot({
        programId,
        sequence: '4',
        asOf: T5,
        creditLimitMinor: '80',
        limitSequence: '4',
        reservations: [],
      }),
      RECONCILIATION_TOPIC,
    );
    expect(await reservationStatus(prisma, programId, 'A')).toBe('RELEASED');
    expect(await reservedTotal(prisma, programId)).toBe(0n);
    expect(
      (await prisma.program.findUniqueOrThrow({ where: { id: programId } }))
        .snapshotSequence,
    ).toBe(4n);
  });

  it('keeps the local limit when the snapshot limit sequence is not newer', async () => {
    const programId = await createProgram(http, token, '100');
    await reserve(http, token, programId, 'A', '30', 'race-reserve').expect(
      201,
    );
    await handler.handle(limitUpdate(programId, '5', '100'), UPDATES);

    await handler.handle(
      snapshot({
        programId,
        sequence: '1',
        asOf: T2,
        creditLimitMinor: '90',
        limitSequence: '4',
        reservations: [],
      }),
      RECONCILIATION_TOPIC,
    );
    expect(await reservationStatus(prisma, programId, 'A')).toBe('RELEASED');
    expect(await reservedTotal(prisma, programId)).toBe(0n);
    expect(await limitOf(prisma, programId)).toEqual({
      creditLimitMinor: 100n,
      limitSequence: 5n,
    });

    await handler.handle(
      snapshot({
        programId,
        sequence: '2',
        asOf: T5,
        creditLimitMinor: '70',
        limitSequence: '5',
        reservations: [{ externalInvoiceId: 'A', programAmountMinor: '30' }],
      }),
      RECONCILIATION_TOPIC,
    );
    expect(await reservationStatus(prisma, programId, 'A')).toBe('ACTIVE');
    expect(await reservedTotal(prisma, programId)).toBe(30n);
    expect(await limitOf(prisma, programId)).toEqual({
      creditLimitMinor: 100n,
      limitSequence: 5n,
    });
  });

  it('releases an in-scope invoice and leaves an in-flight invoice', async () => {
    const programId = await createProgram(http, token, '100');
    now = T0;
    await reserve(http, token, programId, 'OLD', '10', 'scope-old').expect(201);
    now = T2;
    await reserve(http, token, programId, 'NEW', '20', 'scope-new').expect(201);

    await handler.handle(
      snapshot({
        programId,
        sequence: '1',
        asOf: T1,
        creditLimitMinor: '100',
        limitSequence: '1',
        reservations: [],
      }),
      RECONCILIATION_TOPIC,
    );

    expect(await reservationStatus(prisma, programId, 'OLD')).toBe('RELEASED');
    expect(await reservationStatus(prisma, programId, 'NEW')).toBe('ACTIVE');
    expect(await reservedTotal(prisma, programId)).toBe(20n);
    const kept = await prisma.reservation.findFirstOrThrow({
      where: { programId, externalInvoiceId: 'NEW' },
    });
    expect(kept.programAmountMinor).toBe(20n);
  });

  it('inserts a treasury reservation once when the event is redelivered', async () => {
    const programId = await createProgram(http, token, '100');
    const eventId = randomUUID();
    await handler.handle(
      snapshot({
        eventId,
        programId,
        sequence: '1',
        asOf: T2,
        creditLimitMinor: '100',
        limitSequence: '1',
        reservations: [
          { externalInvoiceId: 'INV-NEW', programAmountMinor: '15' },
        ],
      }),
      RECONCILIATION_TOPIC,
    );

    const created = await prisma.reservation.findFirstOrThrow({
      where: { programId, externalInvoiceId: 'INV-NEW' },
    });
    expect(created).toMatchObject({
      origin: 'TREASURY',
      status: 'ACTIVE',
      programAmountMinor: 15n,
      sourceAmountMinor: 15n,
      sourceCurrency: 'USD',
      fxNumerator: RATE_SCALE,
      fxDenominator: RATE_SCALE,
    });
    expect(created.reservedAt.getTime()).toBe(T2.getTime());
    expect(created.fxAsOf.getTime()).toBe(T2.getTime());
    expect(await reservedTotal(prisma, programId)).toBe(15n);

    expect(
      await handler.handle(
        snapshot({
          eventId,
          programId,
          sequence: '1',
          asOf: T2,
          creditLimitMinor: '100',
          limitSequence: '1',
          reservations: [
            { externalInvoiceId: 'INV-NEW', programAmountMinor: '15' },
          ],
        }),
        RECONCILIATION_TOPIC,
      ),
    ).toBe('duplicate');
    expect(await reservedTotal(prisma, programId)).toBe(15n);
    expect(
      await prisma.capacityLedgerEntry.count({
        where: { programId, type: 'RESERVE', actorSubject: 'treasury' },
      }),
    ).toBe(1);
  });

  it('marks a snapshot with a repeated invoice failed and leaves balances', async () => {
    const programId = await createProgram(http, token, '100');
    await reserve(http, token, programId, 'A', '30', 'invalid-reserve').expect(
      201,
    );
    const message = snapshot({
      programId,
      sequence: '1',
      asOf: T2,
      creditLimitMinor: '50',
      limitSequence: '1',
      reservations: [
        { externalInvoiceId: 'A', programAmountMinor: '30' },
        { externalInvoiceId: 'A', programAmountMinor: '10' },
      ],
    });

    await consumer.onMessage(
      RECONCILIATION_TOPIC,
      Buffer.from(JSON.stringify(message)),
      programId,
    );

    expect(await reservedTotal(prisma, programId)).toBe(30n);
    expect(await limitOf(prisma, programId)).toEqual({
      creditLimitMinor: 100n,
      limitSequence: 0n,
    });
    expect(published).toHaveLength(1);
    expect(published[0]?.headers['x-error-code']).toBe('VALIDATION_ERROR');
    expect(published[0]?.headers['x-original-topic']).toBe(
      RECONCILIATION_TOPIC,
    );
    const failed = await prisma.inboxMessage.findUniqueOrThrow({
      where: { eventId: String(message.eventId) },
    });
    expect(failed.status).toBe('FAILED');
    expect(failed.eventType).toBe('RECONCILIATION');
    expect(
      await prisma.inboxMessage.count({
        where: { programId, status: 'APPLIED' },
      }),
    ).toBe(0);
  });

  it('ignores a newer snapshot whose asOf is older than the stored watermark', async () => {
    const programId = await createProgram(http, token, '100');
    await reserve(http, token, programId, 'A', '30', 'asof-reserve').expect(
      201,
    );
    await handler.handle(
      snapshot({
        programId,
        sequence: '1',
        asOf: T2,
        creditLimitMinor: '100',
        limitSequence: '0',
        reservations: [{ externalInvoiceId: 'A', programAmountMinor: '30' }],
      }),
      RECONCILIATION_TOPIC,
    );

    const outcome = await handler.handle(
      snapshot({
        programId,
        sequence: '2',
        asOf: T1,
        creditLimitMinor: '100',
        limitSequence: '0',
        reservations: [],
      }),
      RECONCILIATION_TOPIC,
    );

    expect(outcome).toBe('stale');
    expect(await reservedTotal(prisma, programId)).toBe(30n);
    expect(await reservationStatus(prisma, programId, 'A')).toBe('ACTIVE');
    const program = await prisma.program.findUniqueOrThrow({
      where: { id: programId },
    });
    expect(program.snapshotSequence).toBe(1n);
    expect(program.snapshotAsOf?.getTime()).toBe(T2.getTime());
  });
});

function snapshot(input: {
  programId: string;
  sequence: string;
  asOf: Date;
  creditLimitMinor: string;
  limitSequence: string;
  reservations: { externalInvoiceId: string; programAmountMinor: string }[];
  eventId?: string;
}): Record<string, unknown> {
  return {
    eventId: input.eventId ?? randomUUID(),
    schemaVersion: 1,
    sequence: input.sequence,
    occurredAt: '2026-11-26T18:00:00.000Z',
    programId: input.programId,
    payload: {
      asOf: input.asOf.toISOString(),
      currency: 'USD',
      creditLimitMinor: input.creditLimitMinor,
      limitSequence: input.limitSequence,
      status: 'ACTIVE',
      reservations: input.reservations,
    },
  };
}

function limitUpdate(
  programId: string,
  sequence: string,
  creditLimitMinor: string,
): Record<string, unknown> {
  return {
    eventId: randomUUID(),
    schemaVersion: 1,
    sequence,
    occurredAt: '2026-11-26T18:00:00.000Z',
    programId,
    payload: { currency: 'USD', creditLimitMinor, status: 'ACTIVE' },
  };
}

async function reservedTotal(
  prisma: PrismaService,
  programId: string,
): Promise<bigint> {
  const program = await prisma.program.findUniqueOrThrow({
    where: { id: programId },
  });
  return program.reservedMinor;
}

async function limitOf(
  prisma: PrismaService,
  programId: string,
): Promise<{ creditLimitMinor: bigint; limitSequence: bigint }> {
  const program = await prisma.program.findUniqueOrThrow({
    where: { id: programId },
  });
  return {
    creditLimitMinor: program.creditLimitMinor,
    limitSequence: program.limitSequence,
  };
}

async function reservationStatus(
  prisma: PrismaService,
  programId: string,
  externalInvoiceId: string,
): Promise<string> {
  const row = await prisma.reservation.findFirstOrThrow({
    where: { programId, externalInvoiceId },
  });
  return row.status;
}

async function createProgram(
  http: App,
  token: string,
  creditLimitMinor: string,
): Promise<string> {
  const response = await request(http)
    .post('/v1/programs')
    .set('Authorization', `Bearer ${token}`)
    .send({
      name: 'EU Supply Chain 2026',
      currency: 'USD',
      creditLimitMinor,
    })
    .expect(201);
  return (response.body as { id: string }).id;
}

function reserve(
  http: App,
  token: string,
  programId: string,
  externalInvoiceId: string,
  sourceAmountMinor: string,
  key: string,
): request.Test {
  return request(http)
    .post(`/v1/programs/${programId}/reservations`)
    .set('Authorization', `Bearer ${token}`)
    .set('Idempotency-Key', key)
    .send({ externalInvoiceId, sourceAmountMinor, sourceCurrency: 'USD' });
}

async function releaseReservation(
  http: App,
  token: string,
  programId: string,
  key: string,
): Promise<void> {
  const row = await request(http)
    .get(`/v1/programs/${programId}/reservations`)
    .set('Authorization', `Bearer ${token}`)
    .expect(200);
  const id = (row.body as { data: { id: string }[] }).data[0]?.id ?? '';
  await request(http)
    .post(`/v1/reservations/${id}/release`)
    .set('Authorization', `Bearer ${token}`)
    .set('Idempotency-Key', key)
    .send({})
    .expect(200);
}

function withConnectionLimit(url: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set('connection_limit', '25');
  return parsed.toString();
}
