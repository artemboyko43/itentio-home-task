import { Global, Logger, Module, type Provider } from '@nestjs/common';
import { OpenProgram } from '../application/capacity/open-program';
import { ProgramQueries } from '../application/capacity/program-queries';
import { QuoteInvoice } from '../application/capacity/quote-invoice';
import { ReleaseReservation } from '../application/capacity/release-reservation';
import { ReserveInvoice } from '../application/capacity/reserve-invoice';
import { FxQuoter } from '../application/fx-quoter';
import {
  ACCOUNT_STORE,
  type AccountStore,
} from '../application/ports/account-store';
import { CLOCK, type Clock } from '../application/ports/clock';
import {
  FX_RATE_SOURCE,
  type FxRateSource,
} from '../application/ports/fx-rates';
import {
  METRICS,
  METRICS_EXPORTER,
  type CapacityMetrics,
} from '../application/ports/metrics';
import { ApplyLimitUpdate } from '../application/treasury/apply-limit-update';
import { ApplySnapshot } from '../application/treasury/apply-snapshot';
import { TreasuryInbox } from '../application/treasury/treasury-inbox';
import { PrismaFxRates } from '../infrastructure/fx/prisma-fx-rates';
import { PromMetrics } from '../infrastructure/observability/prom-metrics';
import { PrismaAccountStore } from '../infrastructure/persistence/prisma-account-store';
import { PrismaService } from '../infrastructure/persistence/prisma.service';

const systemClock: Clock = () => new Date();

// The composition root: each port gets its adapter, and each use case is built
// from ports. The use cases themselves know nothing about Nest.
const adapters: Provider[] = [
  PrismaService,
  PrismaAccountStore,
  { provide: ACCOUNT_STORE, useExisting: PrismaAccountStore },
  PrismaFxRates,
  { provide: FX_RATE_SOURCE, useExisting: PrismaFxRates },
  PromMetrics,
  { provide: METRICS, useExisting: PromMetrics },
  { provide: METRICS_EXPORTER, useExisting: PromMetrics },
  { provide: CLOCK, useValue: systemClock },
];

const useCases: Provider[] = [
  {
    provide: FxQuoter,
    useFactory: (rates: FxRateSource) => new FxQuoter(rates),
    inject: [FX_RATE_SOURCE],
  },
  {
    provide: OpenProgram,
    useFactory: (store: AccountStore) => new OpenProgram(store),
    inject: [ACCOUNT_STORE],
  },
  {
    provide: ProgramQueries,
    useFactory: (store: AccountStore) => new ProgramQueries(store),
    inject: [ACCOUNT_STORE],
  },
  {
    provide: QuoteInvoice,
    useFactory: (store: AccountStore, fx: FxQuoter, clock: Clock) =>
      new QuoteInvoice(store, fx, clock),
    inject: [ACCOUNT_STORE, FxQuoter, CLOCK],
  },
  {
    provide: ReserveInvoice,
    useFactory: (
      store: AccountStore,
      fx: FxQuoter,
      clock: Clock,
      metrics: CapacityMetrics,
    ) =>
      new ReserveInvoice(
        store,
        fx,
        clock,
        metrics,
        new Logger(ReserveInvoice.name),
      ),
    inject: [ACCOUNT_STORE, FxQuoter, CLOCK, METRICS],
  },
  {
    provide: ReleaseReservation,
    useFactory: (store: AccountStore, clock: Clock) =>
      new ReleaseReservation(store, clock, new Logger(ReleaseReservation.name)),
    inject: [ACCOUNT_STORE, CLOCK],
  },
  {
    provide: ApplyLimitUpdate,
    useFactory: (store: AccountStore, clock: Clock) =>
      new ApplyLimitUpdate(store, clock),
    inject: [ACCOUNT_STORE, CLOCK],
  },
  {
    provide: ApplySnapshot,
    useFactory: (store: AccountStore, clock: Clock) =>
      new ApplySnapshot(store, clock),
    inject: [ACCOUNT_STORE, CLOCK],
  },
  {
    provide: TreasuryInbox,
    useFactory: (store: AccountStore, clock: Clock) =>
      new TreasuryInbox(store, clock),
    inject: [ACCOUNT_STORE, CLOCK],
  },
];

@Global()
@Module({
  providers: [...adapters, ...useCases],
  exports: [...adapters, ...useCases],
})
export class CoreModule {}
