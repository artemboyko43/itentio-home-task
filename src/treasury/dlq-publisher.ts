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

  async onModuleInit(): Promise<void> {
    if (
      !this.env.KAFKA_ENABLED ||
      !this.env.KAFKA_BROKERS ||
      !this.env.KAFKA_CLIENT_ID
    ) {
      return;
    }
    const kafka = new Kafka({
      clientId: this.env.KAFKA_CLIENT_ID,
      brokers: this.env.KAFKA_BROKERS.split(','),
      retry: { retries: 3 },
    });
    this.producer = kafka.producer();
    try {
      await this.producer.connect();
    } catch (error) {
      this.producer = undefined;
      const message =
        error instanceof Error ? error.message : 'kafka unreachable';
      this.logger.error(message);
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.producer?.disconnect();
  }

  async publish(message: DlqMessage): Promise<void> {
    if (!this.producer || !this.env.KAFKA_DLQ_TOPIC) {
      throw new Error('DLQ publisher is not connected');
    }
    await this.producer.send({
      topic: this.env.KAFKA_DLQ_TOPIC,
      messages: [
        {
          key: message.key ?? undefined,
          value: message.value,
          headers: message.headers,
        },
      ],
    });
  }
}
