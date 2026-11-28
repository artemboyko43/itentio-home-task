import { HttpStatus, type INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { CapacityAccountService } from '../../capacity/capacity-account.service';
import { DomainException } from '../errors/domain.exception';
import { HealthController } from '../../health/health.controller';
import { PrismaService } from '../../prisma/prisma.service';
import { KAFKA_READINESS } from '../../treasury/kafka-readiness';
import { ProgramsController } from '../../programs/programs.controller';
import { mintDevToken } from './mint-dev-token';
import { AuthModule } from './auth.module';
import { UNAUTHENTICATED_DETAIL } from '../errors/problem-details';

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
  const accounts = {
    openProgram: jest.fn(),
    getProgram: jest.fn(),
  };
  const programId = '00000000-0000-4000-8000-000000000001';

  beforeAll(() => {
    Object.assign(process.env, env);
  });

  beforeEach(async () => {
    prisma.$queryRaw.mockReset();
    accounts.openProgram.mockReset();
    accounts.getProgram.mockReset();
    const moduleRef = await Test.createTestingModule({
      imports: [AuthModule],
      controllers: [HealthController, ProgramsController],
      providers: [
        { provide: PrismaService, useValue: prisma },
        { provide: CapacityAccountService, useValue: accounts },
        {
          provide: KAFKA_READINESS,
          useValue: { enabled: false, isReady: () => false },
        },
      ],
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

  it('rejects readiness without a token', async () => {
    const response = await request(app.getHttpServer() as App)
      .get('/health/ready')
      .expect(HttpStatus.UNAUTHORIZED);
    expect(response.body).toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('keeps the database-down body off the problem format', async () => {
    prisma.$queryRaw.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));

    await request(app.getHttpServer() as App)
      .get('/health/ready')
      .set('Authorization', `Bearer ${mintDevToken(process.env)}`)
      .expect(HttpStatus.SERVICE_UNAVAILABLE)
      .expect({ status: 'unavailable', checks: { database: 'down' } });
  });

  it('rejects a protected route without a token', async () => {
    const response = await request(app.getHttpServer() as App)
      .post('/v1/programs')
      .send({
        name: 'EU Supply Chain 2026',
        currency: 'USD',
        creditLimitMinor: '1',
      })
      .expect(HttpStatus.UNAUTHORIZED)
      .expect('content-type', /application\/problem\+json/);

    expect(response.body).toMatchObject({
      status: 401,
      code: 'UNAUTHENTICATED',
      detail: UNAUTHENTICATED_DETAIL,
      instance: '/v1/programs',
    });
    expect(accounts.openProgram).not.toHaveBeenCalled();
  });

  it('accepts a dev token and rejects a token for another audience', async () => {
    accounts.getProgram.mockRejectedValue(
      new DomainException(
        HttpStatus.NOT_FOUND,
        'NOT_FOUND',
        'Not found',
        `Program ${programId} was not found.`,
      ),
    );
    const token = mintDevToken(process.env);
    const http = app.getHttpServer() as App;

    await request(http)
      .get(`/v1/programs/${programId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(HttpStatus.NOT_FOUND)
      .expect((response) => {
        const body = response.body as { code?: string };
        expect(body.code).toBe('NOT_FOUND');
      });
    expect(accounts.getProgram).toHaveBeenCalledWith(programId);

    accounts.getProgram.mockClear();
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
      .get(`/v1/programs/${programId}`)
      .set('Authorization', `Bearer ${wrongAudience}`)
      .expect(HttpStatus.UNAUTHORIZED)
      .expect((response) => {
        const body = response.body as { code?: string };
        expect(body.code).toBe('UNAUTHENTICATED');
      });
    expect(accounts.getProgram).not.toHaveBeenCalled();
  });
});
