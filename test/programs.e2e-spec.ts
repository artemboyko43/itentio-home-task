import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { config as loadDotenv } from 'dotenv';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { loadEnv } from '../src/config/env';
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

const programBody = {
  name: 'EU Supply Chain 2026',
  currency: 'USD',
  creditLimitMinor: '1000000000',
};

describe('programs (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let token: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app, env);
    await app.init();
    prisma = app.get(PrismaService);
    token = mintDevToken(process.env);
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

  it('keeps liveness open and puts readiness and metrics behind a token', async () => {
    const http = app.getHttpServer() as App;

    await request(http)
      .get('/health/live')
      .expect(200)
      .expect({ status: 'ok' });

    for (const path of ['/health/ready', '/metrics']) {
      const closed = await request(http).get(path).expect(401);
      expect(closed.body).toMatchObject({ code: 'UNAUTHENTICATED' });
    }

    await request(http)
      .get('/health/ready')
      .set('Authorization', `Bearer ${token}`)
      .expect(200)
      .expect({ status: 'ok', checks: { database: 'up' } });

    await request(http)
      .get('/metrics')
      .set('Authorization', `Bearer ${token}`)
      .expect(200)
      .expect('content-type', /text\/plain/);

    const docs = await request(http).get('/docs-json').expect(200);
    const spec = docs.body as { paths?: Record<string, unknown> };
    expect(spec.paths).toHaveProperty('/v1/programs');
    expect(spec.paths).toHaveProperty('/v1/programs/{programId}');
    expect(spec.paths).toHaveProperty('/v1/programs/{programId}/availability');

    const missing = await request(http)
      .post('/v1/programs')
      .send(programBody)
      .expect(401)
      .expect('content-type', /application\/problem\+json/);
    expect(missing.body).toMatchObject({ code: 'UNAUTHENTICATED' });

    const bad = await request(http)
      .post('/v1/programs')
      .set('Authorization', 'Bearer not-a-jwt')
      .send(programBody)
      .expect(401);
    expect(bad.body).toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('rejects every /v1 route without a token', async () => {
    const http = app.getHttpServer() as App;
    const id = '00000000-0000-4000-8000-000000000001';
    const routes: ['get' | 'post', string][] = [
      ['post', '/v1/programs'],
      ['get', '/v1/programs'],
      ['get', `/v1/programs/${id}`],
      ['get', `/v1/programs/${id}/availability`],
      ['post', `/v1/programs/${id}/quote`],
      ['post', `/v1/programs/${id}/reservations`],
      ['get', `/v1/programs/${id}/reservations`],
      ['get', `/v1/programs/${id}/ledger`],
      ['get', `/v1/reservations/${id}`],
      ['post', `/v1/reservations/${id}/release`],
    ];

    for (const [method, path] of routes) {
      const response = await request(http)[method](path).send({});
      expect({ method, path, status: response.status }).toEqual({
        method,
        path,
        status: 401,
      });
      expect(response.body).toMatchObject({ code: 'UNAUTHENTICATED' });
    }
  });

  it('lists every program newest first, a page at a time', async () => {
    const http = app.getHttpServer() as App;
    const created: string[] = [];
    for (const name of ['First', 'Second', 'Third']) {
      const response = await request(http)
        .post('/v1/programs')
        .set('Authorization', `Bearer ${token}`)
        .send({ ...programBody, name })
        .expect(201);
      created.push((response.body as { id: string }).id);
    }

    const first = await request(http)
      .get('/v1/programs?limit=2')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    const firstPage = first.body as {
      data: { id: string; name: string; availableMinor: string }[];
      nextCursor: string | null;
    };
    expect(firstPage.data.map((row) => row.name)).toEqual(['Third', 'Second']);
    expect(firstPage.data[0]).toMatchObject({
      id: created[2],
      currency: 'USD',
      creditLimitMinor: '1000000000',
      reservedMinor: '0',
      availableMinor: '1000000000',
      status: 'ACTIVE',
    });
    expect(firstPage.nextCursor).toEqual(expect.any(String));

    const second = await request(http)
      .get(`/v1/programs?limit=2&cursor=${firstPage.nextCursor}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(second.body).toEqual({
      data: [expect.objectContaining({ id: created[0], name: 'First' })],
      nextCursor: null,
    });

    const all = await request(http)
      .get('/v1/programs')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(
      (all.body as { data: { id: string }[] }).data.map((row) => row.id),
    ).toEqual([...created].reverse());
  });

  it('refuses a bad cursor and a limit over 100 on the program list', async () => {
    const http = app.getHttpServer() as App;
    for (const query of ['?cursor=not-a-cursor', '?limit=101', '?limit=0']) {
      const response = await request(http)
        .get(`/v1/programs${query}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(400);
      expect(response.body).toMatchObject({ code: 'VALIDATION_ERROR' });
    }
  });

  it('creates a program and reports availability equal to the limit', async () => {
    const http = app.getHttpServer() as App;
    const requestId = '5d0f0a3e-1c2b-4a55-9e11-0b2d3c4e5f60';

    const missing = await request(http)
      .get('/v1/programs/00000000-0000-4000-8000-000000000099')
      .set('Authorization', `Bearer ${token}`)
      .expect(404)
      .expect('content-type', /application\/problem\+json/);
    expect(missing.body).toMatchObject({ code: 'NOT_FOUND' });

    const invalidId = await request(http)
      .get('/v1/programs/not-a-uuid')
      .set('Authorization', `Bearer ${token}`)
      .expect(400);
    expect(invalidId.body).toMatchObject({ code: 'VALIDATION_ERROR' });

    const created = await request(http)
      .post('/v1/programs')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Request-Id', requestId)
      .send(programBody)
      .expect(201);

    expect(created.headers['x-request-id']).toBe(requestId);
    expect(created.body).toEqual({
      id: expect.any(String) as string,
      name: programBody.name,
      currency: 'USD',
      status: 'ACTIVE',
      creditLimitMinor: '1000000000',
      reservedMinor: '0',
      availableMinor: '1000000000',
      createdAt: expect.stringMatching(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
      ) as string,
    });

    const body = created.body as {
      id: string;
      createdAt: string;
    };

    await request(http)
      .get(`/v1/programs/${body.id}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200)
      .expect(created.body);

    const availability = await request(http)
      .get(`/v1/programs/${body.id}/availability`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    const stored = await prisma.program.findUniqueOrThrow({
      where: { id: body.id },
    });
    expect(availability.body).toEqual({
      programId: body.id,
      currency: 'USD',
      status: 'ACTIVE',
      creditLimitMinor: '1000000000',
      reservedMinor: '0',
      availableMinor: '1000000000',
      asOf: stored.updatedAt.toISOString(),
    });

    const entries = await prisma.capacityLedgerEntry.findMany({
      where: { programId: body.id },
    });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      type: 'LIMIT_SET',
      reservedDeltaMinor: 0n,
      reservedAfterMinor: 0n,
      limitAfterMinor: 1000000000n,
      actorSubject: 'dev-user',
      correlationId: requestId,
      reservationId: null,
      metadata: { creditLimitMinor: '1000000000' },
    });

    const again = await request(http)
      .post('/v1/programs')
      .set('Authorization', `Bearer ${token}`)
      .send(programBody)
      .expect(201);
    const second = again.body as { id: string };
    expect(second.id).not.toBe(body.id);
  });

  it('rejects a numeric credit limit and an unknown currency', async () => {
    const http = app.getHttpServer() as App;

    const numeric = await request(http)
      .post('/v1/programs')
      .set('Authorization', `Bearer ${token}`)
      .send({ ...programBody, creditLimitMinor: 1000000000 })
      .expect(400)
      .expect('content-type', /application\/problem\+json/);
    expect(numeric.body).toMatchObject({ code: 'VALIDATION_ERROR' });

    const longName = await request(http)
      .post('/v1/programs')
      .set('Authorization', `Bearer ${token}`)
      .send({ ...programBody, name: 'A'.repeat(201) })
      .expect(400);
    expect(longName.body).toMatchObject({ code: 'VALIDATION_ERROR' });

    const currency = await request(http)
      .post('/v1/programs')
      .set('Authorization', `Bearer ${token}`)
      .send({ ...programBody, currency: 'XXX' })
      .expect(400);
    expect(currency.body).toMatchObject({ code: 'VALIDATION_ERROR' });

    expect(await prisma.program.count()).toBe(0);
  });
});

function withConnectionLimit(url: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set('connection_limit', '25');
  return parsed.toString();
}
