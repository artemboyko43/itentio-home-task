import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Kafka, type Producer } from 'kafkajs';
import { loadEnv, type Env } from '../config/env';

export const DLQ_PUBLISHER = Symbol('DLQ_PUBLISHER');

export type DlqMessage = {
  key: string | null;
  value: Buffer;
  headers: Record<string, string>;
};

export interface DlqPublisher {
  publish(message: DlqMessage): Promise<void>;
}

@Injectable()
export class KafkaDlqPublisher
  implements DlqPublisher, OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(KafkaDlqPublisher.name);
  private readonly env: Env = loadEnv();
  private producer: Producer | undefined;
  private connecting: Promise<Producer> | undefined;

  async onModuleInit(): Promise<void> {
    if (!this.configured()) {
      return;
    }
    try {
      await this.connect();
    } catch (error) {
      // Kafka may be down at startup. The next publish connects again.
      this.logger.error(messageOf(error, 'kafka unreachable'));
    }
  }

  async onModuleDestroy(): Promise<void> {
    const producer = this.producer;
    this.producer = undefined;
    await producer?.disconnect();
  }

  async publish(message: DlqMessage): Promise<void> {
    const topic = this.env.KAFKA_DLQ_TOPIC;
    if (!this.configured() || !topic) {
      throw new Error('DLQ publisher is not configured');
    }
    const producer = await this.connect();
    await producer.send({
      topic,
      messages: [
        {
          key: message.key ?? undefined,
          value: message.value,
          headers: message.headers,
        },
      ],
    });
  }

  protected createProducer(): Producer {
    const kafka = new Kafka({
      clientId: this.env.KAFKA_CLIENT_ID,
      brokers: (this.env.KAFKA_BROKERS ?? '').split(','),
      retry: { retries: 3 },
    });
    return kafka.producer();
  }

  private connect(): Promise<Producer> {
    if (this.producer) {
      return Promise.resolve(this.producer);
    }
    this.connecting ??= this.open().finally(() => {
      this.connecting = undefined;
    });
    return this.connecting;
  }

  private async open(): Promise<Producer> {
    const producer = this.createProducer();
    try {
      await producer.connect();
    } catch (error) {
      await producer.disconnect().catch(() => undefined);
      throw error;
    }
    this.producer = producer;
    return producer;
  }

  private configured(): boolean {
    return (
      this.env.KAFKA_ENABLED &&
      Boolean(this.env.KAFKA_BROKERS) &&
      Boolean(this.env.KAFKA_CLIENT_ID)
    );
  }
}

function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}
