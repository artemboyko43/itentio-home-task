import type { Reservation } from '../../domain/records';
import { InMemoryAccountStore } from '../testing/in-memory-account-store';
import {
  ReleaseReservation,
  type ReleaseReservationInput,
} from './release-reservation';

const programId = '00000000-0000-4000-8000-000000000001';
const reservationId = '00000000-0000-4000-8000-0000000000aa';
const reservedAt = new Date('2026-11-26T10:00:00.000Z');
const releasedAt = new Date('2026-11-26T12:00:00.000Z');

function setup(reservedMinor: bigint) {
  const store = new InMemoryAccountStore();
  store.addProgram({
    id: programId,
    creditLimitMinor: 100_000n,
    reservedMinor,
  });
  const reservation: Reservation = {
    id: reservationId,
    programId,
    externalInvoiceId: 'INV-1',
    status: 'ACTIVE',
    origin: 'API',
    sourceAmountMinor: 10_000n,
    sourceCurrency: 'EUR',
    programAmountMinor: 10_855n,
    fxNumerator: 1_085_500_000_000n,
    fxDenominator: 1_000_000_000_000n,
    fxAsOf: reservedAt,
    reservedAt,
    releasedAt: null,
    createdAt: reservedAt,
    updatedAt: reservedAt,
  };
  store.state.reservations.set(reservationId, reservation);
  const logger = { log: jest.fn(), error: jest.fn() };
  const release = new ReleaseReservation(store, () => releasedAt, logger);
  return { store, release, logger };
}

function input(key: string): ReleaseReservationInput {
  return {
    reservationId,
    actorSubject: 'dev-user',
    correlationId: 'req-1',
    idempotency: {
      actorSubject: 'dev-user',
      method: 'POST',
      path: `/v1/reservations/${reservationId}/release`,
      key,
    },
    requestHash: 'release',
  };
}

describe('ReleaseReservation', () => {
  it('gives back the stored amount once, even under a new key', async () => {
    const { store, release } = setup(10_855n);

    const first = await release.execute(input('release-key-01'));
    const second = await release.execute(input('release-key-02'));

    expect(first.outcome).toBe('ok');
    expect(first.body).toMatchObject({
      status: 'RELEASED',
      releasedAt: releasedAt.toISOString(),
      availableMinor: '100000',
    });
    expect(second.body).toMatchObject({ status: 'RELEASED' });
    expect(store.state.programs.get(programId)?.reservedMinor).toBe(0n);
    expect(store.ledgerOf(programId)).toEqual([
      expect.objectContaining({
        type: 'RELEASE',
        reservedDeltaMinor: -10_855n,
        reservedAfterMinor: 0n,
      }),
    ]);
  });

  it('refuses to drive the reserved total below zero, and logs it', async () => {
    const { store, release, logger } = setup(100n);

    await expect(
      release.execute(input('release-key-01')),
    ).rejects.toMatchObject({ code: 'INTERNAL' });

    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('Reserved total drifted below zero'),
    );
    expect(store.state.reservations.get(reservationId)?.status).toBe('ACTIVE');
    expect(store.ledgerOf(programId)).toHaveLength(0);
  });

  it('says a reservation it does not know was not found', async () => {
    const { release } = setup(10_855n);

    await expect(
      release.execute({
        ...input('release-key-01'),
        reservationId: '00000000-0000-4000-8000-0000000000bb',
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
