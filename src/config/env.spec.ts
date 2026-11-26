import { loadEnv } from './env';

const validEnv = {
  DATABASE_URL: 'postgresql://capacity:capacity@localhost:5432/capacity',
  JWT_SECRET: 'dev-only-secret-change-me-32chars-min',
  JWT_ISSUER: 'capacity-service',
  JWT_AUDIENCE: 'capacity-api',
  AUTH_DEV_TOKEN_ENABLED: 'true',
  KAFKA_ENABLED: 'false',
};

describe('loadEnv', () => {
  it('boots without Kafka settings when Kafka is disabled', () => {
    const env = loadEnv(validEnv);

    expect(env.KAFKA_ENABLED).toBe(false);
    expect(env.PORT).toBe(3000);
    expect(env.KAFKA_BROKERS).toBeUndefined();
  });

  it('requires Kafka settings when Kafka is enabled', () => {
    expect(() => loadEnv({ ...validEnv, KAFKA_ENABLED: 'true' })).toThrow(
      /KAFKA_BROKERS/,
    );
  });

  it('rejects a short JWT secret', () => {
    expect(() => loadEnv({ ...validEnv, JWT_SECRET: 'too-short' })).toThrow(
      /JWT_SECRET/,
    );
  });
});
