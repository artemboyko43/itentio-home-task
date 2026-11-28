import { HttpStatus, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { ACCOUNT_STORE } from '../../application/ports/account-store';
import {
  KAFKA_READINESS,
  type KafkaReadiness,
} from '../messaging/kafka-readiness';
import { HealthController } from './health.controller';

describe('HealthController', () => {
  let app: INestApplication;
  const store = {
    ping: jest.fn(),
  };
  const kafka: KafkaReadiness = {
    enabled: false,
    isReady: () => false,
  };

  beforeEach(async () => {
    store.ping.mockReset();
    kafka.enabled = false;
    const moduleRef = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [
        { provide: ACCOUNT_STORE, useValue: store },
        { provide: KAFKA_READINESS, useValue: kafka },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('reports the process as live without a database', async () => {
    await request(app.getHttpServer() as App)
      .get('/health/live')
      .expect(HttpStatus.OK)
      .expect({ status: 'ok' });
  });

  it('reports ready when the database answers', async () => {
    store.ping.mockResolvedValueOnce([1]);

    await request(app.getHttpServer() as App)
      .get('/health/ready')
      .expect(HttpStatus.OK)
      .expect({ status: 'ok', checks: { database: 'up' } });
  });

  it('reports unavailable when the database does not answer', async () => {
    store.ping.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));

    await request(app.getHttpServer() as App)
      .get('/health/ready')
      .expect(HttpStatus.SERVICE_UNAVAILABLE)
      .expect({ status: 'unavailable', checks: { database: 'down' } });
  });

  it('reports the consumer when Kafka is enabled', async () => {
    store.ping.mockResolvedValueOnce([1]);
    kafka.enabled = true;

    await request(app.getHttpServer() as App)
      .get('/health/ready')
      .expect(HttpStatus.SERVICE_UNAVAILABLE)
      .expect({
        status: 'unavailable',
        checks: { database: 'up', kafka: 'down' },
      });
  });
});
