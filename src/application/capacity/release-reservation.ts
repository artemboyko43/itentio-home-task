import { randomUUID } from 'node:crypto';
import {
  CapacityError,
  internalError,
  programNotFound,
  reservationNotFound,
} from '../../domain/errors';
import { availableMinor, releaseFrom } from '../../domain/program/program';
import { ConcurrencyConflict } from '../errors';
import type {
  AccountStore,
  AccountTx,
  IdempotencyKey,
} from '../ports/account-store';
import type { Clock } from '../ports/clock';
import type { AppLogger } from '../ports/logger';
import { canRetry, isDuplicate, retrying } from '../retry';
import { presentReservation } from '../views';
import { replayOf, type Reply } from './reserve-invoice';

export type ReleaseReservationInput = {
  reservationId: string;
  actorSubject: string;
  correlationId: string;
  idempotency: IdempotencyKey;
  requestHash: string;
};

// Gives back the program amount stored at reserve time. A second release,
// even under a new key, answers with the released row and moves nothing.
export class ReleaseReservation {
  constructor(
    private readonly store: AccountStore,
    private readonly clock: Clock,
    private readonly logger: AppLogger,
  ) {}

  async execute(input: ReleaseReservationInput): Promise<Reply> {
    const preview = await this.store.findReservation(input.reservationId);
    if (!preview) {
      throw reservationNotFound(input.reservationId);
    }
    return retrying(
      () =>
        this.store.inTransaction((tx) =>
          this.write(tx, input, preview.programId),
        ),
      async (error, attempt) => {
        if (error instanceof CapacityError) {
          throw error;
        }
        if (isDuplicate(error, 'idempotency')) {
          const reply = replayOf(
            await this.store.findSavedReply(input.idempotency),
            input.requestHash,
          );
          if (!reply) {
            throw internalError();
          }
          return reply;
        }
        if (canRetry(error, attempt)) {
          return 'retry';
        }
        throw error;
      },
    );
  }

  private async write(
    tx: AccountTx,
    input: ReleaseReservationInput,
    programId: string,
  ): Promise<Reply> {
    const locked = await tx.lockProgram(programId);
    if (!locked) {
      throw programNotFound(programId);
    }
    const saved = replayOf(
      await tx.findSavedReply(input.idempotency),
      input.requestHash,
    );
    if (saved) {
      return saved;
    }

    const reservation = await tx.findReservation(input.reservationId);
    if (!reservation || reservation.programId !== locked.id) {
      throw reservationNotFound(input.reservationId);
    }

    if (reservation.status === 'RELEASED') {
      const body = presentReservation(
        reservation,
        locked.currency,
        availableMinor(locked),
      );
      await tx.saveReply(input.idempotency, {
        requestHash: input.requestHash,
        outcome: 'ok',
        body,
      });
      return { outcome: 'ok', body };
    }

    const released = releaseFrom(locked, reservation.programAmountMinor);
    if ('drifted' in released) {
      this.logger.error(
        JSON.stringify({
          programId: locked.id,
          reservationId: reservation.id,
          msg: 'Reserved total drifted below zero',
        }),
      );
      throw internalError();
    }

    const row = await tx.markReleased(reservation.id, this.clock());
    if (
      !(await tx.updateProgram(locked.id, locked.version, {
        reservedMinor: released.reservedAfter,
      }))
    ) {
      throw new ConcurrencyConflict();
    }
    await tx.appendLedger([
      {
        id: randomUUID(),
        programId: locked.id,
        reservationId: row.id,
        type: 'RELEASE',
        reservedDeltaMinor: -reservation.programAmountMinor,
        reservedAfterMinor: released.reservedAfter,
        limitAfterMinor: locked.creditLimitMinor,
        actorSubject: input.actorSubject,
        correlationId: input.correlationId,
        metadata: {},
      },
    ]);
    const body = presentReservation(
      row,
      locked.currency,
      locked.creditLimitMinor - released.reservedAfter,
    );
    await tx.saveReply(input.idempotency, {
      requestHash: input.requestHash,
      outcome: 'ok',
      body,
    });
    return { outcome: 'ok', body };
  }
}
