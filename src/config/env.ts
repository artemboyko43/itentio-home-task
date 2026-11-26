import { z } from 'zod';

const kafkaKeys = [
  'KAFKA_BROKERS',
  'KAFKA_CLIENT_ID',
  'KAFKA_GROUP_ID',
  'KAFKA_CAPACITY_UPDATE_TOPIC',
  'KAFKA_RECONCILIATION_TOPIC',
  'KAFKA_DLQ_TOPIC',
] as const;

const envSchema = z
  .object({
    NODE_ENV: z
      .enum(['development', 'test', 'production'])
      .default('development'),
    PORT: z.coerce.number().int().positive().default(3000),
    DATABASE_URL: z.string().min(1),
    JWT_SECRET: z.string().min(32),
    JWT_ISSUER: z.string().min(1),
    JWT_AUDIENCE: z.string().min(1),
    AUTH_DEV_TOKEN_ENABLED: z
      .enum(['true', 'false'])
      .transform((value) => value === 'true'),
    KAFKA_ENABLED: z
      .enum(['true', 'false'])
      .transform((value) => value === 'true'),
    KAFKA_BROKERS: z.string().min(1).optional(),
    KAFKA_CLIENT_ID: z.string().min(1).optional(),
    KAFKA_GROUP_ID: z.string().min(1).optional(),
    KAFKA_CAPACITY_UPDATE_TOPIC: z.string().min(1).optional(),
    KAFKA_RECONCILIATION_TOPIC: z.string().min(1).optional(),
    KAFKA_DLQ_TOPIC: z.string().min(1).optional(),
  })
  .superRefine((value, context) => {
    if (!value.KAFKA_ENABLED) {
      return;
    }
    for (const key of kafkaKeys) {
      if (!value[key]) {
        context.addIssue({
          code: 'custom',
          path: [key],
          message: `${key} is required when KAFKA_ENABLED=true`,
        });
      }
    }
  });

export type Env = z.infer<typeof envSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment\n${details}`);
  }
  return parsed.data;
}
