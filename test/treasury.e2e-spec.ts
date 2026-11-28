import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { config as loadDotenv } from 'dotenv';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { mintDevToken } from '../src/common/auth/mint-dev-token';
import { loadEnv } from '../src/config/env';
import { PrismaService } from '../src/prisma/prisma.service';
import { DLQ_PUBLISHER, type DlqMessage } from '../src/treasury/dlq-publisher';
import { TreasuryConsumer } from '../src/treasury/treasury.consumer';
import { TreasuryHandler } from '../src/treasury/treasury-handler';
import { TreasuryMessageError } from '../src/treasury/treasury-message.error';

loadDotenv({ quiet: true });
process.env.KAFKA_ENABLED = 'false';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error('DATABASE_URL is required for e2e tests');
}
process.env.DATABASE_URL = withConnectionLimit(databaseUrl);
const env = loadEnv();
const topic = 'treasury.capacity.updates';

describe('treasury limit updates (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let handler: TreasuryHandler;
  let consumer: TreasuryConsumer;
  let token: string;
  let http: App;
  const published: DlqMessage[] = [];

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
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
    await prisma.$executeRawUnsafe(
      `TRUNCATE programs, reservations, capacity_ledger_entries,
              idempotency_records, inbox_messages RESTART IDENTITY CASCADE`,
    );
  });

  afterAll(async () => {
    await app.close();
  });

  it('suspends a program through a limit update and still releases', async () => {
    const programId = await createProgram(http, token, '100000');
    const reserved = await reserve(
      http,
      token,
      programId,
      invoice('INV-SUSPEND', '25000', 'USD'),
      'suspend-reserve',
    ).expect(201);
    const reservationId = (reserved.body as { id: string }).id;

    await handler.handle(
      limitUpdate({
        programId,
        sequence: '1',
        creditLimitMinor: '100000',
        status: 'SUSPENDED',
      }),
      topic,
    );

    const denied = await reserve(
      http,
      token,
      programId,
      invoice('INV-NEXT', '1', 'USD'),
      'suspend-reserve-next',
    ).expect(409);
    expect(denied.body).toMatchObject({ code: 'PROGRAM_NOT_ACTIVE' });

    const released = await releaseReservation(
      http,
      token,
      reservationId,
      'suspend-release',
    ).expect(200);
    expect(released.body).toMatchObject({
      status: 'RELEASED',
      availableMinor: '100000',
    });
  });

  it('raises the limit and ignores an older sequence', async () => {
    const programId = await createProgram(http, token, '100000');
    const eventId = randomUUID();

    await handler.handle(
      limitUpdate({
        eventId,
        programId,
        sequence: '2',
        creditLimitMinor: '250000',
        status: 'ACTIVE',
      }),
      topic,
    );

    const raised = await request(http)
      .get(`/v1/programs/${programId}/availability`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(raised.body).toMatchObject({
      creditLimitMinor: '250000',
      availableMinor: '250000',
      status: 'ACTIVE',
    });

    const stale = await handler.handle(
      limitUpdate({
        programId,
        sequence: '1',
        creditLimitMinor: '999999',
        status: 'ACTIVE',
      }),
      topic,
    );
    expect(stale).toBe('stale');

    const unchanged = await request(http)
      .get(`/v1/programs/${programId}/availability`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(unchanged.body).toMatchObject({
      creditLimitMinor: '250000',
      availableMinor: '250000',
    });

    const ignored = await prisma.inboxMessage.findFirst({
      where: { programId, status: 'IGNORED_STALE' },
    });
    expect(ignored?.sequence).toBe(1n);

    expect(
      await handler.handle(
        limitUpdate({
          eventId,
          programId,
          sequence: '2',
          creditLimitMinor: '250000',
          status: 'ACTIVE',
        }),
        topic,
      ),
    ).toBe('duplicate');
    expect(
      await prisma.capacityLedgerEntry.count({
        where: { programId, type: 'LIMIT_SET', actorSubject: 'treasury' },
      }),
    ).toBe(1);
  });

  it('keeps a reservation when the limit falls below the reserved total', async () => {
    const programId = await createProgram(http, token, '100000');
    const reserved = await reserve(
      http,
      token,
      programId,
      invoice('INV-CUT', '50000', 'USD'),
      'limit-cut-reserve',
    ).expect(201);

    await handler.handle(
      limitUpdate({
        programId,
        sequence: '1',
        creditLimitMinor: '10000',
        status: 'ACTIVE',
      }),
      topic,
    );

    const availability = await request(http)
      .get(`/v1/programs/${programId}/availability`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(availability.body).toMatchObject({
      creditLimitMinor: '10000',
      reservedMinor: '50000',
      availableMinor: '-40000',
    });
    const row = await prisma.reservation.findUniqueOrThrow({
      where: { id: (reserved.body as { id: string }).id },
    });
    expect(row.status).toBe('ACTIVE');

    const denied = await reserve(
      http,
      token,
      programId,
      invoice('INV-CUT-NEXT', '1', 'USD'),
      'limit-cut-next',
    ).expect(409);
    expect(denied.body).toMatchObject({ code: 'INSUFFICIENT_CAPACITY' });
  });

  it('creates an unknown program from the limit update', async () => {
    const programId = randomUUID();
    await handler.handle(
      limitUpdate({
        programId,
        sequence: '4',
        creditLimitMinor: '80000',
        status: 'ACTIVE',
      }),
      topic,
    );

    const program = await prisma.program.findUniqueOrThrow({
      where: { id: programId },
    });
    expect(program.name).toBe(`Treasury ${programId}`);
    expect(program.creditLimitMinor).toBe(80000n);
    expect(program.reservedMinor).toBe(0n);
    expect(program.limitSequence).toBe(4n);
    expect(program.snapshotSequence).toBe(0n);

    const ledger = await prisma.capacityLedgerEntry.findMany({
      where: { programId },
    });
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({
      type: 'LIMIT_SET',
      reservedDeltaMinor: 0n,
      actorSubject: 'treasury',
    });
    const inbox = await prisma.inboxMessage.findFirstOrThrow({
      where: { programId },
    });
    expect(inbox.status).toBe('APPLIED');
    expect(inbox.eventType).toBe('LIMIT_UPDATE');
  });

  it('rejects a currency mismatch without changing the program', async () => {
    const programId = await createProgram(http, token, '100000');

    await expect(
      handler.handle(
        limitUpdate({
          programId,
          sequence: '1',
          currency: 'EUR',
          creditLimitMinor: '90000',
          status: 'ACTIVE',
        }),
        topic,
      ),
    ).rejects.toBeInstanceOf(TreasuryMessageError);

    const program = await prisma.program.findUniqueOrThrow({
      where: { id: programId },
    });
    expect(program.currency).toBe('USD');
    expect(program.creditLimitMinor).toBe(100000n);
    expect(program.limitSequence).toBe(0n);
    expect(await prisma.inboxMessage.count({ where: { programId } })).toBe(0);
  });

  it('applies a limit update that was recorded as failed', async () => {
    const programId = await createProgram(http, token, '100000');
    const eventId = randomUUID();
    await handler.markFailed({
      eventId,
      topic,
      programId,
      sequence: 1n,
      payload: {
        currency: 'USD',
        creditLimitMinor: '150000',
        status: 'ACTIVE',
      },
      error: 'DLQ publisher is not connected',
    });

    await handler.handle(
      limitUpdate({
        programId,
        sequence: '1',
        creditLimitMinor: '150000',
        status: 'ACTIVE',
        eventId,
      }),
      topic,
    );

    const program = await prisma.program.findUniqueOrThrow({
      where: { id: programId },
    });
    expect(program.creditLimitMinor).toBe(150000n);
    expect(program.limitSequence).toBe(1n);
    const inbox = await prisma.inboxMessage.findUniqueOrThrow({
      where: { eventId },
    });
    expect(inbox.status).toBe('APPLIED');
    expect(inbox.error).toBeNull();
  });

  it('records a sequence past 64 bits as failed once and moves on', async () => {
    const programId = await createProgram(http, token, '100000');
    const message = limitUpdate({
      programId,
      sequence: '9223372036854775808',
      creditLimitMinor: '150000',
      status: 'ACTIVE',
    });

    await expect(
      consumer.onMessage(topic, Buffer.from(JSON.stringify(message)), null),
    ).resolves.toBeUndefined();

    expect(published).toHaveLength(1);
    const inbox = await prisma.inboxMessage.findUniqueOrThrow({
      where: { eventId: String(message.eventId) },
    });
    expect(inbox).toMatchObject({ status: 'FAILED', sequence: null });
    const program = await prisma.program.findUniqueOrThrow({
      where: { id: programId },
    });
    expect(program.creditLimitMinor).toBe(100000n);
  });

  it('applies a limit update whose payload carries U+0000', async () => {
    const programId = await createProgram(http, token, '100000');
    const message = limitUpdate({
      programId,
      sequence: '1',
      creditLimitMinor: '150000',
      status: 'ACTIVE',
    });
    (message.payload as Record<string, unknown>).note = 'a\u0000b';

    await consumer.onMessage(topic, Buffer.from(JSON.stringify(message)), null);

    expect(published).toHaveLength(0);
    const inbox = await prisma.inboxMessage.findUniqueOrThrow({
      where: { eventId: String(message.eventId) },
    });
    expect(inbox.status).toBe('APPLIED');
    expect(inbox.payload).toMatchObject({ note: 'ab' });
    const program = await prisma.program.findUniqueOrThrow({
      where: { id: programId },
    });
    expect(program.creditLimitMinor).toBe(150000n);
  });

  it('records an invalid payload that carries U+0000 as failed once', async () => {
    const programId = await createProgram(http, token, '100000');
    const message = limitUpdate({
      programId,
      sequence: '1',
      creditLimitMinor: 'x\u0000',
      status: 'ACTIVE',
    });

    await expect(
      consumer.onMessage(topic, Buffer.from(JSON.stringify(message)), null),
    ).resolves.toBeUndefined();

    expect(published).toHaveLength(1);
    const inbox = await prisma.inboxMessage.findUniqueOrThrow({
      where: { eventId: String(message.eventId) },
    });
    expect(inbox.status).toBe('FAILED');
    expect(inbox.payload).toMatchObject({ creditLimitMinor: 'x' });
  });
});

function limitUpdate(input: {
  programId: string;
  sequence: string;
  creditLimitMinor: string;
  status: 'ACTIVE' | 'SUSPENDED';
  eventId?: string;
  currency?: string;
}): Record<string, unknown> {
  return {
    eventId: input.eventId ?? randomUUID(),
    schemaVersion: 1,
    sequence: input.sequence,
    occurredAt: '2026-11-26T10:00:00.000Z',
    programId: input.programId,
    payload: {
      currency: input.currency ?? 'USD',
      creditLimitMinor: input.creditLimitMinor,
      status: input.status,
    },
  };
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

function invoice(
  externalInvoiceId: string,
  sourceAmountMinor: string,
  sourceCurrency: string,
): {
  externalInvoiceId: string;
  sourceAmountMinor: string;
  sourceCurrency: string;
} {
  return { externalInvoiceId, sourceAmountMinor, sourceCurrency };
}

function reserve(
  http: App,
  token: string,
  programId: string,
  body: {
    externalInvoiceId: string;
    sourceAmountMinor: string;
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

function withConnectionLimit(url: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set('connection_limit', '25');
  return parsed.toString();
}
