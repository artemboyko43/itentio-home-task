import { Module } from '@nestjs/common';
import { DLQ_PUBLISHER } from '../application/ports/dead-letter';
import { KafkaDlqPublisher } from '../infrastructure/kafka/kafka-dlq-publisher';
import { KAFKA_READINESS } from '../interfaces/messaging/kafka-readiness';
import { TreasuryConsumer } from '../interfaces/messaging/treasury.consumer';
import { TreasuryHandler } from '../interfaces/messaging/treasury-handler';

// The Kafka side: the consumer that reads treasury messages, and the producer
// that copies the ones we cannot apply to the dead-letter topic.
@Module({
  providers: [
    KafkaDlqPublisher,
    { provide: DLQ_PUBLISHER, useExisting: KafkaDlqPublisher },
    TreasuryHandler,
    TreasuryConsumer,
    { provide: KAFKA_READINESS, useExisting: TreasuryConsumer },
  ],
  exports: [TreasuryHandler, TreasuryConsumer, KAFKA_READINESS],
})
export class TreasuryModule {}
