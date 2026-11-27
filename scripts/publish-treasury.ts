import { config } from 'dotenv';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Kafka } from 'kafkajs';
import { loadEnv } from '../src/config/env';

config({ quiet: true });

void main();

async function main(): Promise<void> {
  const topic = process.argv[2];
  const file = process.argv[3];
  const flag = process.argv.indexOf('--program-id');
  const programId = flag >= 0 ? process.argv[flag + 1] : undefined;
  if (!topic || !file || (flag >= 0 && !programId)) {
    console.error(
      'Usage: tsx scripts/publish-treasury.ts <topic> <file> [--program-id <uuid>]',
    );
    process.exit(1);
  }

  try {
    const env = loadEnv();
    if (!env.KAFKA_ENABLED || !env.KAFKA_BROKERS || !env.KAFKA_CLIENT_ID) {
      throw new Error('KAFKA_ENABLED must be true to publish');
    }
    const body = JSON.parse(readFileSync(file, 'utf8')) as {
      programId?: string;
      eventId?: string;
    };
    body.eventId = randomUUID();
    if (programId) {
      body.programId = programId;
    }
    if (typeof body.programId !== 'string' || body.programId.length === 0) {
      throw new Error('programId is required');
    }
    const kafka = new Kafka({
      clientId: env.KAFKA_CLIENT_ID,
      brokers: env.KAFKA_BROKERS.split(','),
    });
    const producer = kafka.producer();
    await producer.connect();
    await producer.send({
      topic,
      messages: [{ key: body.programId, value: JSON.stringify(body) }],
    });
    await producer.disconnect();
  } catch (error) {
    const message = error instanceof Error ? error.message : 'publish failed';
    console.error(message);
    process.exit(1);
  }
}
