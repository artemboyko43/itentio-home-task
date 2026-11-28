import { MetricsService } from '../metrics/metrics.service';
import type { DlqMessage } from './dlq-publisher';
import { TreasuryConsumer } from './treasury.consumer';
import { TreasuryHandler } from './treasury-handler';
import { TreasuryMessageError } from './treasury-message.error';

const topic = 'treasury.capacity.updates';
const eventId = '3b1f0a2c-1111-4222-8333-444455556666';

const env = {
  DATABASE_URL: 'postgresql://capacity:capacity@localhost:5432/capacity',
  JWT_SECRET: 'dev-only-secret-change-me-32chars-min',
  JWT_ISSUER: 'capacity-service',
  JWT_AUDIENCE: 'capacity-api',
  AUTH_DEV_TOKEN_ENABLED: 'true',
  KAFKA_ENABLED: 'false',
};

describe('TreasuryConsumer', () => {
  beforeAll(() => {
    Object.assign(process.env, env);
  });

  it('publishes a non-retryable message to the DLQ and resolves', async () => {
    const handler = {
      handle: jest
        .fn()
        .mockRejectedValue(
          new TreasuryMessageError(
            'CURRENCY_MISMATCH',
            'Program currency is USD.',
            eventId,
          ),
        ),
      markFailed: jest.fn().mockResolvedValue(undefined),
    };
    const published: DlqMessage[] = [];
    const dlq = {
      publish: jest.fn((message: DlqMessage) => {
        published.push(message);
        return Promise.resolve();
      }),
    };
    const metrics = new MetricsService();
    const consumer = new TreasuryConsumer(
      handler as unknown as TreasuryHandler,
      dlq,
      metrics,
    );
    const value = Buffer.from(
      JSON.stringify({
        eventId,
        schemaVersion: 1,
        sequence: '2',
        programId: '0f3c1c2e-7b2a-4e3a-9c1d-6b5a8e2f4d10',
        payload: { currency: 'EUR' },
      }),
    );

    await expect(
      consumer.onMessage(topic, value, null),
    ).resolves.toBeUndefined();

    expect(handler.handle).toHaveBeenCalledTimes(1);
    expect(handler.markFailed).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId,
        topic,
        error: 'Program currency is USD.',
      }),
    );
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({
      value,
      headers: {
        'x-error-code': 'CURRENCY_MISMATCH',
        'x-error-message': 'Program currency is USD.',
        'x-original-topic': topic,
      },
    });
    expect(await metrics.registry.metrics()).toContain('result="dlq"');
  });

  it('publishes unparseable JSON without an inbox row', async () => {
    const handler = {
      handle: jest.fn(),
      markFailed: jest.fn(),
    };
    const dlq = { publish: jest.fn().mockResolvedValue(undefined) };
    const consumer = new TreasuryConsumer(
      handler as unknown as TreasuryHandler,
      dlq,
      new MetricsService(),
    );

    await expect(
      consumer.onMessage(topic, Buffer.from('{'), null),
    ).resolves.toBeUndefined();

    expect(handler.handle).not.toHaveBeenCalled();
    expect(handler.markFailed).not.toHaveBeenCalled();
    expect(dlq.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        headers: expect.objectContaining({
          'x-error-code': 'INVALID_JSON',
        }) as unknown,
      }),
    );
  });

  it('leaves a retryable failure on the topic', async () => {
    const handler = {
      handle: jest
        .fn()
        .mockRejectedValue(
          Object.assign(new Error('db down'), { code: 'P1001' }),
        ),
      markFailed: jest.fn(),
    };
    const dlq = { publish: jest.fn() };
    const consumer = new TreasuryConsumer(
      handler as unknown as TreasuryHandler,
      dlq,
      new MetricsService(),
    );
    (consumer as unknown as { retryDelays: number[] }).retryDelays = [];

    await expect(
      consumer.onMessage(topic, Buffer.from('{"eventId":"x"}'), null),
    ).rejects.toThrow(/db down/);
    expect(dlq.publish).not.toHaveBeenCalled();
    expect(handler.markFailed).not.toHaveBeenCalled();
  });

  it('dead-letters a sequence past 64 bits once and records no sequence', async () => {
    const handler = {
      handle: jest
        .fn()
        .mockRejectedValue(
          new TreasuryMessageError(
            'VALIDATION_ERROR',
            'sequence is invalid.',
            eventId,
          ),
        ),
      markFailed: jest.fn().mockResolvedValue(undefined),
    };
    const dlq = { publish: jest.fn().mockResolvedValue(undefined) };
    const consumer = new TreasuryConsumer(
      handler as unknown as TreasuryHandler,
      dlq,
      new MetricsService(),
    );
    const value = Buffer.from(
      JSON.stringify({
        eventId,
        schemaVersion: 1,
        sequence: '9223372036854775808',
        programId: '0f3c1c2e-7b2a-4e3a-9c1d-6b5a8e2f4d10',
        payload: { currency: 'USD' },
      }),
    );

    await expect(
      consumer.onMessage(topic, value, null),
    ).resolves.toBeUndefined();
    expect(dlq.publish).toHaveBeenCalledTimes(1);
    expect(handler.markFailed).toHaveBeenCalledWith(
      expect.objectContaining({ eventId, sequence: undefined }),
    );
  });

  it('strips U+0000 from the payload it records as failed', async () => {
    const handler = {
      handle: jest
        .fn()
        .mockRejectedValue(
          new TreasuryMessageError('VALIDATION_ERROR', 'invalid', eventId),
        ),
      markFailed: jest.fn().mockResolvedValue(undefined),
    };
    const consumer = new TreasuryConsumer(
      handler as unknown as TreasuryHandler,
      { publish: jest.fn().mockResolvedValue(undefined) },
      new MetricsService(),
    );
    const value = Buffer.from(
      JSON.stringify({ eventId, payload: { note: 'a\u0000b' } }),
    );

    await consumer.onMessage(topic, value, null);
    expect(handler.markFailed).toHaveBeenCalledWith(
      expect.objectContaining({ payload: { note: 'ab' } }),
    );
  });

  it.each([
    ['a busy connection pool', { code: 'P2028' }],
    ['an operation timeout', { code: 'P1008' }],
    ['a client that cannot start', { errorCode: 'P1001' }],
  ])('leaves %s on the topic', async (_label, fields) => {
    const handler = {
      handle: jest
        .fn()
        .mockRejectedValue(
          Object.assign(new Error('Transaction API error'), fields),
        ),
      markFailed: jest.fn(),
    };
    const dlq = { publish: jest.fn() };
    const consumer = new TreasuryConsumer(
      handler as unknown as TreasuryHandler,
      dlq,
      new MetricsService(),
    );
    (consumer as unknown as { retryDelays: number[] }).retryDelays = [];

    await expect(
      consumer.onMessage(topic, Buffer.from(`{"eventId":"${eventId}"}`), null),
    ).rejects.toThrow(/Transaction API error/);
    expect(dlq.publish).not.toHaveBeenCalled();
    expect(handler.markFailed).not.toHaveBeenCalled();
  });

  it('does not mark the inbox failed when the DLQ publish fails', async () => {
    const handler = {
      handle: jest
        .fn()
        .mockRejectedValue(
          new TreasuryMessageError(
            'CURRENCY_MISMATCH',
            'Program currency is USD.',
            eventId,
          ),
        ),
      markFailed: jest.fn(),
    };
    const dlq = {
      publish: jest
        .fn()
        .mockRejectedValue(new Error('DLQ publisher is not connected')),
    };
    const consumer = new TreasuryConsumer(
      handler as unknown as TreasuryHandler,
      dlq,
      new MetricsService(),
    );
    const value = Buffer.from(
      JSON.stringify({
        eventId,
        programId: '0f3c1c2e-7b2a-4e3a-9c1d-6b5a8e2f4d10',
      }),
    );

    await expect(consumer.onMessage(topic, value, null)).rejects.toThrow(
      /not connected/,
    );
    expect(handler.markFailed).not.toHaveBeenCalled();
  });
});
