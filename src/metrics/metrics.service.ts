import { Injectable } from '@nestjs/common';
import { Counter, Histogram, Registry } from 'prom-client';

export type ReserveResult = 'reserved' | 'insufficient' | 'rejected';

@Injectable()
export class MetricsService {
  readonly registry = new Registry();
  readonly reservations: Counter<'result'>;
  readonly reserveDuration: Histogram<string>;

  constructor() {
    this.reservations = new Counter({
      name: 'capacity_reservations_total',
      help: 'Reserve attempts by result',
      labelNames: ['result'],
      registers: [this.registry],
    });
    this.reserveDuration = new Histogram({
      name: 'capacity_reserve_duration_seconds',
      help: 'Reserve duration in seconds',
      registers: [this.registry],
    });
  }
}
