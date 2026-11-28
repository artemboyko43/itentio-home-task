import { CapacityError } from '../../domain/errors';
import { FxQuoter } from '../fx-quoter';
import type { CapacityMetrics } from '../ports/metrics';
import { InMemoryAccountStore } from '../testing/in-memory-account-store';
import { ReleaseReservation } from './release-reservation';
import { ReserveInvoice, type ReserveInvoiceInput } from './reserve-invoice';

const programId = '00000000-0000-4000-8000-000000000001';
const now = new Date('2026-11-26T12:00:00.000Z');
const clock = (): Date => now;

function setup(limit = 100_000n) {
  const store = new InMemoryAccountStore();
  store.addProgram({ id: programId, creditLimitMinor: limit });
  const findRate = jest.fn().mockResolvedValue({
    numerator: 1_085_500_000_000n,
    denominator: 1_000_000_000_000n,
    asOf: new Date('2026-11-26T00:00:00.000Z'),
  });
  const counted: string[] = [];
  const metrics: CapacityMetrics = {
    startReserveTimer: () => () => undefined,
    countReserve: (result) => counted.push(result),
    countTreasury: () => undefined,
  };
  const logger = { log: jest.fn(), error: jest.fn() };
  const reserve = new ReserveInvoice(
    store,
    new FxQuoter({ findRate }),
    clock,
    metrics,
    logger,
  );
  return { store, reserve, findRate, counted, logger };
}

function input(
  overrides: Partial<ReserveInvoiceInput> = {},
): ReserveInvoiceInput {
  return {
    programId,
    externalInvoiceId: 'INV-1',
    sourceAmountMinor: 10_000n,
    sourceCurrency: 'EUR',
    actorSubject: 'dev-user',
    correlationId: 'req-1',
    idempotency: {
      actorSubject: 'dev-user',
      method: 'POST',
      path: `/v1/programs/${programId}/reservations`,
      key: 'reserve-key-01',
    },
    requestHash: 'hash-1',
    ...overrides,
  };
}

describe('ReserveInvoice', () => {
  it('holds the converted amount, writes one ledger row, and saves the reply', async () => {
    const { store, reserve, counted } = setup();

    const reply = await reserve.execute(input());

    expect(reply.outcome).toBe('created');
    expect(reply.body).toMatchObject({
      programAmountMinor: '10855',
      fxRate: '1.085500000000',
      availableMinor: '89145',
    });
    expect(store.state.programs.get(programId)?.reservedMinor).toBe(10_855n);
    expect(store.ledgerOf(programId)).toEqual([
      expect.objectContaining({
        type: 'RESERVE',
        reservedDeltaMinor: 10_855n,
        reservedAfterMinor: 10_855n,
      }),
    ]);
    expect(store.state.replies.size).toBe(1);
    expect(counted).toEqual(['reserved']);
  });

  it('refuses an invoice that does not fit and writes nothing', async () => {
    const { store, reserve, counted, logger } = setup(10_000n);

    await expect(reserve.execute(input())).rejects.toMatchObject({
      code: 'INSUFFICIENT_CAPACITY',
    });

    expect(store.reservationsOf(programId)).toHaveLength(0);
    expect(store.ledgerOf(programId)).toHaveLength(0);
    expect(store.state.programs.get(programId)?.reservedMinor).toBe(0n);
    expect(counted).toEqual(['insufficient']);
    expect(logger.log).toHaveBeenCalledWith(
      expect.stringContaining('Insufficient capacity'),
    );
  });

  it('answers a replay from the saved reply, without FX and without counting', async () => {
    const { store, reserve, findRate, counted } = setup();
    const first = await reserve.execute(input());
    findRate.mockClear();

    const again = await reserve.execute(input());

    expect(again).toEqual({ ...first, replayed: true });
    expect(findRate).not.toHaveBeenCalled();
    expect(store.ledgerOf(programId)).toHaveLength(1);
    expect(counted).toEqual(['reserved']);
  });

  it('refuses the same key with a different request', async () => {
    const { reserve } = setup();
    await reserve.execute(input());

    await expect(
      reserve.execute(input({ requestHash: 'hash-2' })),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  });

  it('retries when the program version moved, and holds the amount once', async () => {
    const { store, reserve } = setup();
    store.versionConflicts = 1;

    const reply = await reserve.execute(input());

    expect(reply.outcome).toBe('created');
    expect(store.transactions).toBe(2);
    expect(store.reservationsOf(programId)).toHaveLength(1);
    expect(store.ledgerOf(programId)).toHaveLength(1);
    expect(store.state.programs.get(programId)?.reservedMinor).toBe(10_855n);
  });

  it('says a released invoice cannot be reserved again', async () => {
    const { store, reserve } = setup();
    const first = await reserve.execute(input());
    await new ReleaseReservation(store, clock, {
      log: jest.fn(),
      error: jest.fn(),
    }).execute({
      reservationId: first.body.id,
      actorSubject: 'dev-user',
      correlationId: 'req-2',
      idempotency: { ...input().idempotency, key: 'release-key-01' },
      requestHash: 'release',
    });

    const again = reserve.execute(
      input({ idempotency: { ...input().idempotency, key: 'reserve-key-02' } }),
    );
    await expect(again).rejects.toBeInstanceOf(CapacityError);
    await expect(again).rejects.toMatchObject({
      code: 'INVOICE_ALREADY_RESERVED',
    });
  });
});
