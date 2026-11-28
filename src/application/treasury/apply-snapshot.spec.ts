import { TreasuryMessageError } from '../../domain/errors';
import { InMemoryAccountStore } from '../testing/in-memory-account-store';
import { ApplySnapshot, type SnapshotInput } from './apply-snapshot';

const programId = '00000000-0000-4000-8000-000000000001';
const T1 = new Date('2026-11-26T10:01:00.000Z');
const T2 = new Date('2026-11-26T10:02:00.000Z');
const now = new Date('2026-11-26T12:00:00.000Z');

function setup() {
  const store = new InMemoryAccountStore();
  store.addProgram({
    id: programId,
    creditLimitMinor: 100n,
    reservedMinor: 30n,
  });
  store.state.reservations.set('local-a', {
    id: 'local-a',
    programId,
    externalInvoiceId: 'A',
    status: 'ACTIVE',
    origin: 'API',
    sourceAmountMinor: 30n,
    sourceCurrency: 'USD',
    programAmountMinor: 30n,
    fxNumerator: 1n,
    fxDenominator: 1n,
    fxAsOf: T1,
    reservedAt: T1,
    releasedAt: null,
    createdAt: T1,
    updatedAt: T1,
  });
  return { store, apply: new ApplySnapshot(store, () => now) };
}

function snapshot(overrides: Partial<SnapshotInput> = {}): SnapshotInput {
  return {
    eventId: 'event-1',
    topic: 'treasury.capacity.reconciliations',
    sequence: 1n,
    programId,
    asOf: T2,
    currency: 'USD',
    creditLimitMinor: 80n,
    limitSequence: 1n,
    status: 'ACTIVE',
    reservations: [{ externalInvoiceId: 'B', programAmountMinor: 20n }],
    payload: {},
    ...overrides,
  };
}

describe('ApplySnapshot', () => {
  it('writes the limit row first, then each reservation change', async () => {
    const { store, apply } = setup();

    expect(await apply.execute(snapshot())).toBe('applied');

    expect(
      store
        .ledgerOf(programId)
        .map((row) => [
          row.type,
          row.reservedDeltaMinor,
          row.reservedAfterMinor,
          row.limitAfterMinor,
        ]),
    ).toEqual([
      ['LIMIT_SET', 0n, 30n, 80n],
      ['RELEASE', -30n, 0n, 80n],
      ['RESERVE', 20n, 20n, 80n],
    ]);
    expect(store.state.programs.get(programId)).toMatchObject({
      creditLimitMinor: 80n,
      reservedMinor: 20n,
      limitSequence: 1n,
      snapshotSequence: 1n,
      snapshotAsOf: T2,
    });
    expect(store.state.inbox.get('event-1')?.status).toBe('APPLIED');
  });

  it('treats a second delivery of the event as a duplicate', async () => {
    const { store, apply } = setup();
    await apply.execute(snapshot());

    expect(await apply.execute(snapshot())).toBe('duplicate');
    expect(store.ledgerOf(programId)).toHaveLength(3);
  });

  it('ignores a snapshot that would move asOf backwards', async () => {
    const { store, apply } = setup();
    await apply.execute(snapshot());

    expect(
      await apply.execute(
        snapshot({ eventId: 'event-2', sequence: 2n, asOf: T1 }),
      ),
    ).toBe('stale');
    expect(store.state.inbox.get('event-2')?.status).toBe('IGNORED_STALE');
    expect(store.state.programs.get(programId)?.reservedMinor).toBe(20n);
  });

  it('refuses a snapshot in another currency and changes nothing', async () => {
    const { store, apply } = setup();

    await expect(
      apply.execute(snapshot({ currency: 'EUR' })),
    ).rejects.toBeInstanceOf(TreasuryMessageError);
    expect(store.ledgerOf(programId)).toHaveLength(0);
    expect(store.state.inbox.size).toBe(0);
  });

  it('refuses a snapshot for a program it does not know, and creates nothing', async () => {
    const { store, apply } = setup();
    const unknown = '00000000-0000-4000-8000-000000000099';

    await expect(
      apply.execute(snapshot({ eventId: 'event-3', programId: unknown })),
    ).rejects.toMatchObject({
      name: 'TreasuryMessageError',
      code: 'PROGRAM_NOT_FOUND',
      eventId: 'event-3',
    });
    expect(store.state.programs.has(unknown)).toBe(false);
    expect(store.state.reservations.size).toBe(1);
    expect(store.state.inbox.size).toBe(0);
  });
});
