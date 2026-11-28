import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Program } from '@prisma/client';
import { DomainException } from '../common/errors/domain.exception';
import { FX_RATE_PROVIDER, type FxRateProvider } from '../fx/fx-rate.provider';
import type { LedgerPage } from '../ledger/ledger.presenter';
import { MetricsService, type ReserveResult } from '../metrics/metrics.service';
import { PrismaService } from '../prisma/prisma.service';
import type { AccountContext } from './account.support';
import type {
  ApplyLimitUpdate,
  ApplySnapshot,
  LimitUpdateOutcome,
  OpenProgram,
  ReleaseReservation,
  ReserveInvoice,
  StoredResponse,
} from './account.types';
import { CLOCK, type Clock } from './clock';
import {
  getReservation as readReservation,
  listLedger as readLedger,
  listReservations as readReservations,
  openProgram as createProgram,
  quoteInvoice,
  requireProgram,
} from './capacity-reads';
import {
  findSavedReply,
  releaseReservation as releaseStored,
  reserveInvoice,
} from './reservation-account';
import type {
  QuoteView,
  ReservationPage,
  ReservationView,
} from './reservation-view';
import {
  applyLimitUpdate as applyStoredLimit,
  applySnapshot as applyStoredSnapshot,
} from './treasury-account';

export type {
  ApplyLimitUpdate,
  ApplySnapshot,
  LimitUpdateOutcome,
  OpenProgram,
  ReleaseReservation,
  ReserveInvoice,
  StoredResponse,
} from './account.types';

@Injectable()
export class CapacityAccountService {
  private readonly logger = new Logger(CapacityAccountService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(FX_RATE_PROVIDER) private readonly fx: FxRateProvider,
    private readonly metrics: MetricsService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  openProgram(input: OpenProgram): Promise<Program> {
    return createProgram(this.prisma, input);
  }

  getProgram(id: string): Promise<Program> {
    return requireProgram(this.prisma, id);
  }

  getReservation(id: string): Promise<ReservationView> {
    return readReservation(this.prisma, id);
  }

  listReservations(input: {
    programId: string;
    status?: 'ACTIVE' | 'RELEASED';
    limit: number;
    cursor?: string;
  }): Promise<ReservationPage> {
    return readReservations(this.prisma, input);
  }

  listLedger(input: {
    programId: string;
    limit: number;
    cursor?: string;
  }): Promise<LedgerPage> {
    return readLedger(this.prisma, input);
  }

  quote(input: {
    programId: string;
    sourceCurrency: string;
    sourceAmountMinor: bigint;
  }): Promise<QuoteView> {
    return quoteInvoice(this.prisma, this.fx, input, this.clock());
  }

  release(input: ReleaseReservation): Promise<StoredResponse> {
    return releaseStored(this.context(), input);
  }

  async reserve(input: ReserveInvoice): Promise<StoredResponse> {
    const stop = this.metrics.reserveDuration.startTimer();
    try {
      // A replay must not depend on today's FX rate or program state.
      const saved = await findSavedReply(this.context(), input);
      if (saved) {
        return saved;
      }
      const preview = await requireProgram(this.prisma, input.programId);
      const quoted = await this.fx.quote(
        input.sourceCurrency,
        preview.currency,
        input.sourceAmountMinor,
        this.clock(),
      );
      const result = await reserveInvoice(this.context(), input, quoted);
      if (!result.replayed) {
        this.count('reserved', input.programId);
      }
      return result;
    } catch (error) {
      const insufficient =
        error instanceof DomainException &&
        error.code === 'INSUFFICIENT_CAPACITY';
      this.count(insufficient ? 'insufficient' : 'rejected', input.programId);
      throw error;
    } finally {
      stop();
    }
  }

  applyLimitUpdate(input: ApplyLimitUpdate): Promise<LimitUpdateOutcome> {
    return applyStoredLimit(this.context(), input);
  }

  applySnapshot(input: ApplySnapshot): Promise<LimitUpdateOutcome> {
    return applyStoredSnapshot(this.context(), input);
  }

  private context(): AccountContext {
    return { prisma: this.prisma, clock: this.clock, logger: this.logger };
  }

  private count(result: ReserveResult, programId: string): void {
    this.metrics.reservations.inc({ result });
    if (result === 'reserved') {
      return;
    }
    this.logger.log(
      JSON.stringify({
        result,
        programId,
        msg:
          result === 'insufficient'
            ? 'Insufficient capacity'
            : 'Reserve rejected',
      }),
    );
  }
}
