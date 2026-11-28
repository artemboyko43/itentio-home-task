import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { type Consumer, type ConsumerCrashEvent, Kafka } from 'kafkajs';
import { Prisma } from '@prisma/client';
import { DomainException } from '../common/errors/domain.exception';
import { loadEnv, type Env } from '../config/env';
import { MetricsService } from '../metrics/metrics.service';
import { DLQ_PUBLISHER, type DlqPublisher } from './dlq-publisher';
import { readEventId } from './limit-update';
import { storableJson } from './storable-json';
import { TreasuryHandler } from './treasury-handler';
import { TreasuryMessageError } from './treasury-message.error';
import type { KafkaReadiness } from './kafka-readiness';

const RETRY_DELAYS_MS = [50, 200, 500];
const MAX_SEQUENCE = (1n << 63n) - 1n;
// Connection loss, timeouts, a busy pool, and serialization failures. These
// say nothing about the message, so it stays on the topic.
const RETRYABLE_CODES = new Set([
  '40P01',
  '40001',
  'P1001',
  'P1002',
  'P1008',
  'P1017',
  'P2024',
  'P2028',
  'P2034',
]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class TreasuryConsumer
  implements OnModuleInit, OnModuleDestroy, KafkaReadiness
{
  private readonly logger = new Logger(TreasuryConsumer.name);
  private readonly env: Env = loadEnv();
  private consumer: Consumer | undefined;
  private ready = false;
  private stopped = false;
  private wakeSupervisor: (() => void) | undefined;
  private retryDelays: readonly number[] = RETRY_DELAYS_MS;

  constructor(
    private readonly handler: TreasuryHandler,
    @Inject(DLQ_PUBLISHER) private readonly dlq: DlqPublisher,
    private readonly metrics: MetricsService,
  ) {}

  get enabled(): boolean {
    return this.env.KAFKA_ENABLED;
  }

  isReady(): boolean {
    return this.ready;
  }

  onModuleInit(): void {
    if (!this.brokerSettings()) {
      return;
    }
    void this.supervise();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    this.wake();
    await this.consumer?.disconnect();
  }

  async onMessage(
    topic: string,
    value: Buffer | null,
    key: string | null,
  ): Promise<void> {
    const raw = value ?? Buffer.alloc(0);
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw.toString('utf8')) as unknown;
    } catch (error) {
      await this.publishDlq(topic, raw, key, 'INVALID_JSON', error);
      this.log({ topic, outcome: 'dlq', key });
      return;
    }

    const eventId = readEventId(parsed);
    const programId = readUuid(parsed, 'programId');
    const sequence = readSequence(parsed);
    const reservationCount = countReservations(parsed);
    try {
      const outcome = await this.attempt(() =>
        this.handler.handle(parsed, topic),
      );
      if (outcome !== 'duplicate') {
        this.metrics.treasury.inc({
          topic,
          result: outcome === 'stale' ? 'stale' : 'applied',
        });
      }
      this.log({
        eventId,
        programId,
        sequence: sequence?.toString(),
        topic,
        outcome,
        ...snapshotCount(reservationCount),
      });
    } catch (error) {
      if (isRetryableTreasuryError(error)) {
        this.log({
          eventId,
          programId,
          sequence: sequence?.toString(),
          topic,
          outcome: 'retry',
          ...snapshotCount(reservationCount),
        });
        throw error;
      }
      const code =
        error instanceof TreasuryMessageError ? error.code : 'INTERNAL';
      const failedEventId =
        error instanceof TreasuryMessageError
          ? (error.eventId ?? eventId)
          : eventId;
      await this.publishDlq(topic, raw, programId ?? key, code, error);
      if (failedEventId) {
        await this.handler.markFailed({
          eventId: failedEventId,
          topic,
          programId,
          sequence,
          payload: jsonPayload(parsed),
          error: messageOf(error),
        });
      }
      this.log({
        eventId: failedEventId,
        programId,
        sequence: sequence?.toString(),
        topic,
        outcome: 'dlq',
        ...snapshotCount(reservationCount),
      });
    }
  }

  private brokerSettings(): {
    brokers: string;
    clientId: string;
    groupId: string;
    topics: [string, string];
  } | null {
    const brokers = this.env.KAFKA_BROKERS;
    const clientId = this.env.KAFKA_CLIENT_ID;
    const groupId = this.env.KAFKA_GROUP_ID;
    const updates = this.env.KAFKA_CAPACITY_UPDATE_TOPIC;
    const reconciliations = this.env.KAFKA_RECONCILIATION_TOPIC;
    if (
      !this.env.KAFKA_ENABLED ||
      !brokers ||
      !clientId ||
      !groupId ||
      !updates ||
      !reconciliations
    ) {
      return null;
    }
    return {
      brokers,
      clientId,
      groupId,
      topics: [updates, reconciliations],
    };
  }

  private async supervise(): Promise<void> {
    let delayMs = 1_000;
    while (!this.stopped) {
      const settings = this.brokerSettings();
      if (!settings) {
        return;
      }
      const kafka = new Kafka({
        clientId: settings.clientId,
        brokers: settings.brokers.split(','),
        retry: { retries: 3 },
      });
      const consumer = kafka.consumer({ groupId: settings.groupId });
      this.consumer = consumer;
      let abandoned = false;
      consumer.on(consumer.events.GROUP_JOIN, () => {
        this.ready = true;
        delayMs = 1_000;
      });
      consumer.on(consumer.events.DISCONNECT, () => {
        this.ready = false;
      });
      consumer.on(consumer.events.CRASH, (event: ConsumerCrashEvent) => {
        this.ready = false;
        if (!event.payload.restart) {
          abandoned = true;
          this.wake();
        }
      });
      try {
        await consumer.connect();
        await consumer.subscribe({
          topics: settings.topics,
          fromBeginning: true,
        });
        await consumer.run({
          eachMessage: async ({ topic, message }) => {
            await this.onMessage(
              topic,
              message.value,
              message.key ? message.key.toString('utf8') : null,
            );
          },
        });
        await this.waitUntil(() => this.stopped || abandoned);
        this.ready = false;
        await consumer.disconnect().catch(() => undefined);
        if (this.stopped) {
          return;
        }
      } catch (error) {
        this.ready = false;
        this.logger.error(messageOf(error));
        await consumer.disconnect().catch(() => undefined);
        if (this.stopped) {
          return;
        }
      }
      await sleep(delayMs);
      delayMs = Math.min(delayMs * 2, 30_000);
    }
  }

  private waitUntil(done: () => boolean): Promise<void> {
    if (done()) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.wakeSupervisor = () => {
        if (done()) {
          this.wakeSupervisor = undefined;
          resolve();
        }
      };
      if (done()) {
        this.wakeSupervisor = undefined;
        resolve();
      }
    });
  }

  private wake(): void {
    this.wakeSupervisor?.();
  }

  private async attempt<T>(work: () => Promise<T>): Promise<T> {
    let last: unknown;
    for (let attempt = 0; attempt <= this.retryDelays.length; attempt++) {
      try {
        return await work();
      } catch (error) {
        last = error;
        const delay = this.retryDelays[attempt];
        if (
          !isRetryableTreasuryError(error) ||
          delay === undefined ||
          this.stopped
        ) {
          throw error;
        }
        await sleep(delay);
      }
    }
    throw last;
  }

  private async publishDlq(
    topic: string,
    value: Buffer,
    key: string | null,
    code: string,
    error: unknown,
  ): Promise<void> {
    await this.dlq.publish({
      key,
      value,
      headers: {
        'x-error-code': code,
        'x-error-message': messageOf(error).slice(0, 500),
        'x-original-topic': topic,
      },
    });
    this.metrics.treasury.inc({ topic, result: 'dlq' });
  }

  private log(fields: Record<string, unknown>): void {
    this.logger.log(JSON.stringify(fields));
  }
}

export function isRetryableTreasuryError(error: unknown): boolean {
  if (
    error instanceof TreasuryMessageError ||
    error instanceof DomainException
  ) {
    return false;
  }
  const code = errorCode(error);
  if (code !== undefined && RETRYABLE_CODES.has(code)) {
    return true;
  }
  return (
    error instanceof Error &&
    /ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|timeout|closed the connection|Connection terminated/i.test(
      error.message,
    )
  );
}

function errorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') {
    return undefined;
  }
  if ('code' in error && typeof error.code === 'string') {
    return error.code;
  }
  // PrismaClientInitializationError carries its code as errorCode.
  if ('errorCode' in error && typeof error.errorCode === 'string') {
    return error.errorCode;
  }
  return undefined;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'Treasury message failed';
}

function readUuid(value: unknown, field: string): string | undefined {
  if (!value || typeof value !== 'object' || !(field in value)) {
    return undefined;
  }
  const found = value[field as keyof typeof value];
  return typeof found === 'string' && UUID.test(found) ? found : undefined;
}

function readSequence(value: unknown): bigint | undefined {
  if (!value || typeof value !== 'object' || !('sequence' in value)) {
    return undefined;
  }
  const sequence = value.sequence;
  if (typeof sequence !== 'string' || !/^[0-9]+$/.test(sequence)) {
    return undefined;
  }
  const parsed = BigInt(sequence);
  return parsed <= MAX_SEQUENCE ? parsed : undefined;
}

function countReservations(value: unknown): number | undefined {
  if (!value || typeof value !== 'object' || !('payload' in value)) {
    return undefined;
  }
  const payload = value.payload;
  if (!payload || typeof payload !== 'object' || !('reservations' in payload)) {
    return undefined;
  }
  return Array.isArray(payload.reservations)
    ? payload.reservations.length
    : undefined;
}

function snapshotCount(
  reservationCount: number | undefined,
): { reservationCount: number } | Record<string, never> {
  return reservationCount !== undefined && reservationCount > 20
    ? { reservationCount }
    : {};
}

function jsonPayload(value: unknown): Prisma.InputJsonValue {
  if (!value || typeof value !== 'object' || !('payload' in value)) {
    return {};
  }
  return storableJson(value.payload);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
