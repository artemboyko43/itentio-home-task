import { Injectable } from '@nestjs/common';
import { Counter, Histogram, Registry } from 'prom-client';
import type {
  CapacityMetrics,
  MetricsExporter,
  ReserveResult,
  TreasuryResult,
} from '../../application/ports/metrics';

// The three Prometheus metrics, kept in a registry of their own.
@Injectable()
export class PromMetrics implements CapacityMetrics, MetricsExporter {
  readonly registry = new Registry();
  private readonly reservations: Counter<'result'>;
  private readonly reserveDuration: Histogram<string>;
  private readonly treasury: Counter<'topic' | 'result'>;

  constructor() {
    this.reservations = new Counter({
      name: 'capacity_reservations_total',
      help: 'Reserves saved or refused. A replay of a saved reserve is not counted',
      labelNames: ['result'],
      registers: [this.registry],
    });
    this.treasury = new Counter({
      name: 'capacity_treasury_messages_total',
      help: 'Treasury messages by topic and result',
      labelNames: ['topic', 'result'],
      registers: [this.registry],
    });
    this.reserveDuration = new Histogram({
      name: 'capacity_reserve_duration_seconds',
      help: 'Reserve duration in seconds',
      registers: [this.registry],
    });
  }

  get contentType(): string {
    return this.registry.contentType;
  }

  render(): Promise<string> {
    return this.registry.metrics();
  }

  startReserveTimer(): () => void {
    const stop = this.reserveDuration.startTimer();
    return () => {
      stop();
    };
  }

  countReserve(result: ReserveResult): void {
    this.reservations.inc({ result });
  }

  countTreasury(topic: string, result: TreasuryResult): void {
    this.treasury.inc({ topic, result });
  }
}
