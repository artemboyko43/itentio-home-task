import { randomUUID } from 'node:crypto';
import {
  CapacityError,
  idempotencyConflict,
  internalError,
  invoiceAlreadyReserved,
  programNotFound,
} from '../../domain/errors';
import type { FxQuote } from '../../domain/money/fx';
import { assertActive, reserveOn } from '../../domain/program/program';
import { ConcurrencyConflict } from '../errors';
import type { FxQuoter } from '../fx-quoter';
import type {
  AccountStore,
  AccountTx,
  IdempotencyKey,
  ReplyOutcome,
  SavedReply,
} from '../ports/account-store';
import type { Clock } from '../ports/clock';
import type { AppLogger } from '../ports/logger';
import type { CapacityMetrics, ReserveResult } from '../ports/metrics';
import { canRetry, isDuplicate, retrying } from '../retry';
import { presentReservation, type ReservationView } from '../views';

export type ReserveInvoiceInput = {
  programId: string;
  externalInvoiceId: string;
  sourceAmountMinor: bigint;
  sourceCurrency: string;
  actorSubject: string;
  correlationId: string;
  idempotency: IdempotencyKey;
  requestHash: string;
};

export type Reply = {
  outcome: ReplyOutcome;
  body: ReservationView;
  replayed?: boolean;
};

// The reply saved under this key, if the same request was answered before.
// A different request under the same key is refused.
export function replayOf(
  saved: SavedReply | null,
  requestHash: string,
): Reply | null {
  if (!saved) {
    return null;
  }
  if (saved.requestHash !== requestHash) {
    throw idempotencyConflict();
  }
  return { outcome: saved.outcome, body: saved.body, replayed: true };
}

export class ReserveInvoice {
  constructor(
    private readonly store: AccountStore,
    private readonly fx: FxQuoter,
    private readonly clock: Clock,
    private readonly metrics: CapacityMetrics,
    private readonly logger: AppLogger,
  ) {}

  async execute(input: ReserveInvoiceInput): Promise<Reply> {
    const stop = this.metrics.startReserveTimer();
    try {
      // A replay must not depend on today's FX rate or program state.
      const saved = replayOf(
        await this.store.findSavedReply(input.idempotency),
        input.requestHash,
      );
      if (saved) {
        return saved;
      }
      const preview = await this.store.findProgram(input.programId);
      if (!preview) {
        throw programNotFound(input.programId);
      }
      const quoted = await this.fx.quote(
        input.sourceCurrency,
        preview.currency,
        input.sourceAmountMinor,
        this.clock(),
      );
      const reply = await retrying(
        () => this.store.inTransaction((tx) => this.write(tx, input, quoted)),
        async (error, attempt) => {
          if (error instanceof CapacityError) {
            throw error;
          }
          if (isDuplicate(error, 'idempotency')) {
            return this.savedReply(input);
          }
          if (isDuplicate(error, 'invoice')) {
            throw invoiceAlreadyReserved(
              input.programId,
              input.externalInvoiceId,
            );
          }
          if (canRetry(error, attempt)) {
            return 'retry';
          }
          throw error;
        },
      );
      if (!reply.replayed) {
        this.count('reserved', input.programId);
      }
      return reply;
    } catch (error) {
      const insufficient =
        error instanceof CapacityError &&
        error.code === 'INSUFFICIENT_CAPACITY';
      this.count(insufficient ? 'insufficient' : 'rejected', input.programId);
      throw error;
    } finally {
      stop();
    }
  }

  private async write(
    tx: AccountTx,
    input: ReserveInvoiceInput,
    quoted: FxQuote,
  ): Promise<Reply> {
    const locked = await tx.lockProgram(input.programId);
    if (!locked) {
      throw programNotFound(input.programId);
    }
    const saved = replayOf(
      await tx.findSavedReply(input.idempotency),
      input.requestHash,
    );
    if (saved) {
      return saved;
    }
    assertActive(locked);
    if (await tx.findReservationByInvoice(locked.id, input.externalInvoiceId)) {
      throw invoiceAlreadyReserved(locked.id, input.externalInvoiceId);
    }

    const reservedAfter = reserveOn(locked, quoted.programAmountMinor);
    const created = await tx.insertReservation({
      id: randomUUID(),
      programId: locked.id,
      externalInvoiceId: input.externalInvoiceId,
      status: 'ACTIVE',
      origin: 'API',
      sourceAmountMinor: input.sourceAmountMinor,
      sourceCurrency: input.sourceCurrency,
      programAmountMinor: quoted.programAmountMinor,
      fxNumerator: quoted.numerator,
      fxDenominator: quoted.denominator,
      fxAsOf: quoted.asOf,
      reservedAt: this.clock(),
    });
    if (
      !(await tx.updateProgram(locked.id, locked.version, {
        reservedMinor: reservedAfter,
      }))
    ) {
      throw new ConcurrencyConflict();
    }
    await tx.appendLedger([
      {
        id: randomUUID(),
        programId: locked.id,
        reservationId: created.id,
        type: 'RESERVE',
        reservedDeltaMinor: quoted.programAmountMinor,
        reservedAfterMinor: reservedAfter,
        limitAfterMinor: locked.creditLimitMinor,
        actorSubject: input.actorSubject,
        correlationId: input.correlationId,
        metadata: {},
      },
    ]);
    const body = presentReservation(
      created,
      locked.currency,
      locked.creditLimitMinor - reservedAfter,
    );
    await tx.saveReply(input.idempotency, {
      requestHash: input.requestHash,
      outcome: 'created',
      body,
    });
    return { outcome: 'created', body };
  }

  private async savedReply(input: ReserveInvoiceInput): Promise<Reply> {
    const reply = replayOf(
      await this.store.findSavedReply(input.idempotency),
      input.requestHash,
    );
    if (!reply) {
      throw internalError();
    }
    return reply;
  }

  private count(result: ReserveResult, programId: string): void {
    this.metrics.countReserve(result);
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
