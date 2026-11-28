export const METRICS = Symbol('METRICS');
export const METRICS_EXPORTER = Symbol('METRICS_EXPORTER');

export type ReserveResult = 'reserved' | 'insufficient' | 'rejected';
export type TreasuryResult = 'applied' | 'stale' | 'dlq';

export interface CapacityMetrics {
  // Returns the function that stops the timer.
  startReserveTimer(): () => void;
  countReserve(result: ReserveResult): void;
  countTreasury(topic: string, result: TreasuryResult): void;
}

export interface MetricsExporter {
  readonly contentType: string;
  render(): Promise<string>;
}
