import { HttpStatus, type INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { HealthController } from '../../health/health.controller';
import { PrismaService } from '../../prisma/prisma.service';
import { mintDevToken } from './mint-dev-token';
import { AuthModule } from './auth.module';
import { UNAUTHENTICATED_DETAIL } from '../errors/problem-details';
import { PingController } from '../../ping/ping.controller';

const env = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://capacity:capacity@localhost:5432/capacity',
  JWT_SECRET: 'dev-only-secret-change-me-32chars-min',
  JWT_ISSUER: 'capacity-service',
  JWT_AUDIENCE: 'capacity-api',
  AUTH_DEV_TOKEN_ENABLED: 'true',
  KAFKA_ENABLED: 'false',
};

describe('JWT auth', () => {
  let app: INestApplication;
  const prisma = { $queryRaw: jest.fn() };

  beforeAll(() => {
    Object.assign(process.env, env);
  });

  beforeEach(async () => {
    prisma.$queryRaw.mockReset();
    const moduleRef = await Test.createTestingModule({
      imports: [AuthModule],
      controllers: [HealthController, PingController],
      providers: [{ provide: PrismaService, useValue: prisma }],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('allows health probes without a token', async () => {
    await request(app.getHttpServer() as App)
      .get('/health/live')
      .expect(HttpStatus.OK)
      .expect({ status: 'ok' });
  });

  it('keeps the database-down body off the problem format', async () => {
    prisma.$queryRaw.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));

    await request(app.getHttpServer() as App)
      .get('/health/ready')
      .expect(HttpStatus.SERVICE_UNAVAILABLE)
      .expect({ status: 'unavailable', checks: { database: 'down' } });
  });

  it('rejects a protected route without a token', async () => {
    const response = await request(app.getHttpServer() as App)
      .get('/v1/ping')
      .expect(HttpStatus.UNAUTHORIZED)
      .expect('content-type', /application\/problem\+json/);

    expect(response.body).toMatchObject({
      status: 401,
      code: 'UNAUTHENTICATED',
      detail: UNAUTHENTICATED_DETAIL,
      instance: '/v1/ping',
    });
  });

  it('accepts a dev token and rejects a token for another audience', async () => {
    const token = mintDevToken(process.env);
    const http = app.getHttpServer() as App;

    await request(http)
      .get('/v1/ping')
      .set('Authorization', `Bearer ${token}`)
      .expect(HttpStatus.OK)
      .expect({ sub: 'dev-user' });

    const wrongAudience = new JwtService({
      secret: env.JWT_SECRET,
      signOptions: {
        algorithm: 'HS256',
        expiresIn: '12h',
        issuer: env.JWT_ISSUER,
        audience: 'other',
      },
    }).sign({ sub: 'dev-user' });

    await request(http)
      .get('/v1/ping')
      .set('Authorization', `Bearer ${wrongAudience}`)
      .expect(HttpStatus.UNAUTHORIZED)
      .expect((response) => {
        const body = response.body as { code?: string };
        expect(body.code).toBe('UNAUTHENTICATED');
      });
  });
});
