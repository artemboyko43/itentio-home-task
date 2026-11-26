import { Module } from '@nestjs/common';
import { CapacityModule } from '../capacity/capacity.module';
import { MetricsModule } from '../metrics/metrics.module';
import { KafkaDlqPublisher, DLQ_PUBLISHER } from './dlq-publisher';
import { KAFKA_READINESS } from './kafka-readiness';
import { TreasuryConsumer } from './treasury.consumer';
import { TreasuryHandler } from './treasury-handler';

@Module({
  imports: [CapacityModule, MetricsModule],
  providers: [
    TreasuryHandler,
    KafkaDlqPublisher,
    { provide: DLQ_PUBLISHER, useExisting: KafkaDlqPublisher },
    TreasuryConsumer,
    { provide: KAFKA_READINESS, useExisting: TreasuryConsumer },
  ],
  exports: [TreasuryHandler, KAFKA_READINESS],
})
export class TreasuryModule {}
