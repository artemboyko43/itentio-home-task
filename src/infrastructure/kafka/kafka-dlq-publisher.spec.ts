import type { Producer } from 'kafkajs';
import type { DlqMessage } from '../../application/ports/dead-letter';
import { KafkaDlqPublisher } from './kafka-dlq-publisher';

const kafkaEnv = {
  DATABASE_URL: 'postgresql://capacity:capacity@localhost:5432/capacity',
  JWT_SECRET: 'dev-only-secret-change-me-32chars-min',
  JWT_ISSUER: 'capacity-service',
  JWT_AUDIENCE: 'capacity-api',
  AUTH_DEV_TOKEN_ENABLED: 'true',
  KAFKA_ENABLED: 'true',
  KAFKA_BROKERS: 'localhost:9092',
  KAFKA_CLIENT_ID: 'capacity-service',
  KAFKA_GROUP_ID: 'capacity-service',
  KAFKA_CAPACITY_UPDATE_TOPIC: 'treasury.capacity.updates',
  KAFKA_RECONCILIATION_TOPIC: 'treasury.capacity.reconciliations',
  KAFKA_DLQ_TOPIC: 'treasury.capacity.dlq',
};

const message: DlqMessage = {
  key: 'program',
  value: Buffer.from('{}'),
  headers: { 'x-error-code': 'VALIDATION_ERROR' },
};

type FakeProducer = {
  connect: jest.Mock;
  send: jest.Mock;
  disconnect: jest.Mock;
};

class TestPublisher extends KafkaDlqPublisher {
  readonly producers: FakeProducer[] = [];
  connectResults: (Error | undefined)[] = [];

  protected createProducer(): Producer {
    const outcome = this.connectResults.shift();
    const producer: FakeProducer = {
      connect: jest.fn(() =>
        outcome ? Promise.reject(outcome) : Promise.resolve(),
      ),
      send: jest.fn().mockResolvedValue([]),
      disconnect: jest.fn().mockResolvedValue(undefined),
    };
    this.producers.push(producer);
    return producer as unknown as Producer;
  }
}

describe('KafkaDlqPublisher', () => {
  const saved = { ...process.env };

  beforeEach(() => {
    Object.assign(process.env, kafkaEnv);
  });

  afterEach(() => {
    process.env = { ...saved };
  });

  it('connects on the next publish when Kafka was down at startup', async () => {
    const publisher = new TestPublisher();
    publisher.connectResults = [new Error('ECONNREFUSED'), undefined];

    await publisher.onModuleInit();
    expect(publisher.producers).toHaveLength(1);
    expect(publisher.producers[0]?.disconnect).toHaveBeenCalled();

    await publisher.publish(message);
    expect(publisher.producers).toHaveLength(2);
    expect(publisher.producers[1]?.send).toHaveBeenCalledWith({
      topic: 'treasury.capacity.dlq',
      messages: [
        {
          key: 'program',
          value: message.value,
          headers: message.headers,
        },
      ],
    });

    await publisher.publish(message);
    expect(publisher.producers).toHaveLength(2);
  });

  it('throws while the broker is still down, so the message is redelivered', async () => {
    const publisher = new TestPublisher();
    publisher.connectResults = [
      new Error('ECONNREFUSED'),
      new Error('ECONNREFUSED'),
    ];

    await publisher.onModuleInit();
    await expect(publisher.publish(message)).rejects.toThrow(/ECONNREFUSED/);
  });

  it('shares one connect between publishes that arrive together', async () => {
    const publisher = new TestPublisher();
    await Promise.all([publisher.publish(message), publisher.publish(message)]);
    expect(publisher.producers).toHaveLength(1);
    expect(publisher.producers[0]?.send).toHaveBeenCalledTimes(2);
  });

  it('refuses to publish when Kafka is turned off', async () => {
    process.env.KAFKA_ENABLED = 'false';
    const publisher = new TestPublisher();
    await expect(publisher.publish(message)).rejects.toThrow(/not configured/);
    expect(publisher.producers).toHaveLength(0);
  });
});
