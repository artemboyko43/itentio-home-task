import { Controller, Get, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { configureApp } from './app.setup';
import { loadEnv } from './config/env';

@Controller('v1/ping')
class PingController {
  @Get()
  ping(): { ok: true } {
    return { ok: true };
  }
}

const baseEnv = {
  DATABASE_URL: 'postgresql://capacity:capacity@localhost:5432/capacity',
  JWT_SECRET: 'dev-only-secret-change-me-32chars-min',
  JWT_ISSUER: 'capacity-service',
  JWT_AUDIENCE: 'capacity-api',
  AUTH_DEV_TOKEN_ENABLED: 'false',
  KAFKA_ENABLED: 'false',
};

describe('configureApp', () => {
  let app: INestApplication | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  async function start(nodeEnv: string): Promise<App> {
    const moduleRef = await Test.createTestingModule({
      controllers: [PingController],
    }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app, loadEnv({ ...baseEnv, NODE_ENV: nodeEnv }));
    await app.init();
    return app.getHttpServer() as App;
  }

  it('serves no Swagger pages in production', async () => {
    const http = await start('production');
    await request(http).get('/docs').expect(404);
    await request(http).get('/docs-json').expect(404);
  });

  it('serves Swagger outside production', async () => {
    const http = await start('development');
    await request(http).get('/docs').expect(200);
    const spec = await request(http).get('/docs-json').expect(200);
    expect((spec.body as { paths: object }).paths).toHaveProperty('/v1/ping');
  });
});
