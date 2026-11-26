import {
  type LocalReservation,
  type SnapshotReservation,
  reconcile,
  resolveLimit,
} from './reconcile';

const T0 = new Date('2026-01-01T00:00:00.000Z');
const T1 = new Date('2026-01-01T00:01:00.000Z');
const T2 = new Date('2026-01-01T00:02:00.000Z');
const T3 = new Date('2026-01-01T00:03:00.000Z');
const T4 = new Date('2026-01-01T00:04:00.000Z');
const T5 = new Date('2026-01-01T00:05:00.000Z');

function local(
  overrides: Partial<LocalReservation> &
    Pick<LocalReservation, 'id' | 'externalInvoiceId'>,
): LocalReservation {
  return {
    status: 'ACTIVE',
    programAmountMinor: 30n,
    reservedAt: T1,
    releasedAt: null,
    ...overrides,
  };
}

function snapshot(
  externalInvoiceId: string,
  programAmountMinor: bigint,
  source?: SnapshotReservation['source'],
): SnapshotReservation {
  return source
    ? { externalInvoiceId, programAmountMinor, source }
    : { externalInvoiceId, programAmountMinor };
}

describe('reconcile', () => {
  it('keeps an active reservation that happened after asOf', () => {
    const row = local({ id: 'a', externalInvoiceId: 'A' });

    expect(reconcile([row], [], T0)).toEqual([]);
    expect(reconcile([row], [snapshot('A', 40n)], T0)).toEqual([]);
  });

  it('keeps a release that happened after asOf', () => {
    const row = local({
      id: 'a',
      externalInvoiceId: 'A',
      status: 'RELEASED',
      releasedAt: T4,
    });

    expect(reconcile([row], [snapshot('A', 30n)], T3)).toEqual([]);
    expect(reconcile([row], [], T3)).toEqual([]);
  });

  it('leaves an in-scope active row unchanged when the amount matches', () => {
    const row = local({ id: 'a', externalInvoiceId: 'A', reservedAt: T1 });

    expect(
      reconcile(
        [row],
        [snapshot('A', 30n, { sourceAmountMinor: 1n, sourceCurrency: 'EUR' })],
        T2,
      ),
    ).toEqual([]);
  });

  it('adjusts an in-scope active row when the amount differs', () => {
    const row = local({ id: 'a', externalInvoiceId: 'A', reservedAt: T1 });
    const source = { sourceAmountMinor: 40n, sourceCurrency: 'EUR' };

    expect(reconcile([row], [snapshot('A', 40n)], T2)).toEqual([
      { kind: 'adjust', id: 'a', programAmountMinor: 40n },
    ]);
    expect(reconcile([row], [snapshot('A', 40n, source)], T2)).toEqual([
      { kind: 'adjust', id: 'a', programAmountMinor: 40n, source },
    ]);
  });

  it('releases an in-scope active row the snapshot omits', () => {
    const row = local({ id: 'a', externalInvoiceId: 'A', reservedAt: T0 });

    expect(reconcile([row], [], T0)).toEqual([{ kind: 'release', id: 'a' }]);
  });

  it('reopens a released row the snapshot still lists, including a missing release time', () => {
    const released = local({
      id: 'a',
      externalInvoiceId: 'A',
      status: 'RELEASED',
      releasedAt: T1,
    });
    const source = { sourceAmountMinor: 25n, sourceCurrency: 'USD' };

    expect(reconcile([released], [snapshot('A', 25n)], T2)).toEqual([
      { kind: 'reopen', id: 'a', programAmountMinor: 25n },
    ]);
    expect(
      reconcile(
        [{ ...released, releasedAt: null }],
        [snapshot('A', 25n, source)],
        T2,
      ),
    ).toEqual([{ kind: 'reopen', id: 'a', programAmountMinor: 25n, source }]);
  });

  it('leaves a released row released when the snapshot omits it', () => {
    const row = local({
      id: 'a',
      externalInvoiceId: 'A',
      status: 'RELEASED',
      releasedAt: T1,
    });

    expect(reconcile([row], [], T2)).toEqual([]);
  });

  it('inserts a snapshot invoice that has no local row', () => {
    const source = { sourceAmountMinor: 10n, sourceCurrency: 'USD' };

    expect(reconcile([], [snapshot('C', 10n)], T2)).toEqual([
      {
        kind: 'insert',
        row: { externalInvoiceId: 'C', programAmountMinor: 10n },
      },
    ]);
    expect(reconcile([], [snapshot('C', 10n, source)], T2)).toEqual([
      {
        kind: 'insert',
        row: { externalInvoiceId: 'C', programAmountMinor: 10n, source },
      },
    ]);
  });

  it('orders insert and release by invoice id and leaves the in-flight row alone', () => {
    const inFlight = local({
      id: 'row-z',
      externalInvoiceId: 'A',
      reservedAt: T1,
    });
    const inScope = local({
      id: 'row-a',
      externalInvoiceId: 'M',
      reservedAt: T0,
      programAmountMinor: 10n,
    });

    expect(reconcile([inScope, inFlight], [snapshot('B', 5n)], T0)).toEqual([
      {
        kind: 'insert',
        row: { externalInvoiceId: 'B', programAmountMinor: 5n },
      },
      { kind: 'release', id: 'row-a' },
    ]);
  });

  it('follows the worked snapshot story for invoice A', () => {
    const active = local({
      id: 'a',
      externalInvoiceId: 'A',
      programAmountMinor: 30n,
      reservedAt: T1,
    });

    expect(reconcile([active], [], T0)).toEqual([]);
    expect(reconcile([active], [snapshot('A', 30n)], T2)).toEqual([]);

    const released = { ...active, status: 'RELEASED' as const, releasedAt: T4 };
    expect(reconcile([released], [snapshot('A', 30n)], T3)).toEqual([]);
    expect(reconcile([released], [], T5)).toEqual([]);
  });
});

describe('resolveLimit', () => {
  const current = {
    sequence: 5n,
    creditLimitMinor: 100n,
    status: 'ACTIVE' as const,
  };

  it('keeps the stored limit when the incoming sequence is older or equal', () => {
    expect(
      resolveLimit(current, {
        sequence: 4n,
        creditLimitMinor: 90n,
        status: 'SUSPENDED',
      }),
    ).toEqual({ action: 'keep' });
    expect(
      resolveLimit(current, {
        sequence: 5n,
        creditLimitMinor: 90n,
        status: 'ACTIVE',
      }),
    ).toEqual({
      action: 'keep',
    });
  });

  it('applies a strictly newer limit sequence', () => {
    expect(
      resolveLimit(
        { sequence: 1n, creditLimitMinor: 100n, status: 'ACTIVE' },
        {
          sequence: 2n,
          creditLimitMinor: 80n,
          status: 'ACTIVE',
        },
      ),
    ).toEqual({
      action: 'apply',
      sequence: 2n,
      creditLimitMinor: 80n,
      status: 'ACTIVE',
    });
  });
});
