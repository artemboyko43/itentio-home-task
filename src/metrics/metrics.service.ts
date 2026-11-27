import { Injectable } from '@nestjs/common';
import { Counter, Histogram, Registry } from 'prom-client';

export type ReserveResult = 'reserved' | 'insufficient' | 'rejected';

@Injectable()
export class MetricsService {
  readonly registry = new Registry();
  readonly reservations: Counter<'result'>;
  readonly reserveDuration: Histogram<string>;
  readonly treasury: Counter<'topic' | 'result'>;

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
}
