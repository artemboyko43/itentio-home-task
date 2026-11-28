export type ProgramStatus = 'ACTIVE' | 'SUSPENDED';

export type SourceWrite = {
  sourceAmountMinor: bigint;
  sourceCurrency: string;
};

export type ReservationWrite = {
  externalInvoiceId: string;
  programAmountMinor: bigint;
  source?: SourceWrite;
};

export type LocalReservation = {
  id: string;
  externalInvoiceId: string;
  status: 'ACTIVE' | 'RELEASED';
  programAmountMinor: bigint;
  reservedAt: Date;
  releasedAt: Date | null;
};

export type SnapshotReservation = {
  externalInvoiceId: string;
  programAmountMinor: bigint;
  source?: SourceWrite;
};

export type ReservationOp =
  | { kind: 'insert'; row: ReservationWrite }
  | {
      kind: 'adjust';
      id: string;
      programAmountMinor: bigint;
      source?: SourceWrite;
    }
  | {
      kind: 'reopen';
      id: string;
      programAmountMinor: bigint;
      source?: SourceWrite;
    }
  | { kind: 'release'; id: string };

export type LimitState = {
  sequence: bigint;
  creditLimitMinor: bigint;
  status: ProgramStatus;
};

export type LimitDecision =
  | { action: 'keep' }
  | {
      action: 'apply';
      sequence: bigint;
      creditLimitMinor: bigint;
      status: ProgramStatus;
    };

export function resolveLimit(
  current: LimitState,
  incoming: LimitState,
): LimitDecision {
  if (incoming.sequence <= current.sequence) {
    return { action: 'keep' };
  }
  return {
    action: 'apply',
    sequence: incoming.sequence,
    creditLimitMinor: incoming.creditLimitMinor,
    status: incoming.status,
  };
}

export function reconcile(
  local: readonly LocalReservation[],
  snapshot: readonly SnapshotReservation[],
  asOf: Date,
): ReservationOp[] {
  const localByInvoice = new Map(
    local.map((row) => [row.externalInvoiceId, row]),
  );
  const snapshotByInvoice = new Map(
    snapshot.map((row) => [row.externalInvoiceId, row]),
  );
  const invoiceIds = [
    ...new Set([...localByInvoice.keys(), ...snapshotByInvoice.keys()]),
  ].sort();
  const asOfMs = asOf.getTime();
  const operations: ReservationOp[] = [];

  for (const invoiceId of invoiceIds) {
    const current = localByInvoice.get(invoiceId);
    const incoming = snapshotByInvoice.get(invoiceId);
    const operation = current
      ? operationForExisting(current, incoming, asOfMs)
      : operationForInsert(incoming);
    if (operation) {
      operations.push(operation);
    }
  }

  return operations;
}

function operationForExisting(
  current: LocalReservation,
  incoming: SnapshotReservation | undefined,
  asOfMs: number,
): ReservationOp | undefined {
  if (current.status === 'ACTIVE' && current.reservedAt.getTime() > asOfMs) {
    return undefined;
  }
  if (
    current.status === 'RELEASED' &&
    current.releasedAt !== null &&
    current.releasedAt.getTime() > asOfMs
  ) {
    return undefined;
  }
  if (!incoming) {
    return current.status === 'ACTIVE'
      ? { kind: 'release', id: current.id }
      : undefined;
  }
  if (current.status === 'ACTIVE') {
    if (current.programAmountMinor === incoming.programAmountMinor) {
      return undefined;
    }
    return {
      kind: 'adjust',
      id: current.id,
      programAmountMinor: incoming.programAmountMinor,
      ...sourceField(incoming.source),
    };
  }
  return {
    kind: 'reopen',
    id: current.id,
    programAmountMinor: incoming.programAmountMinor,
    ...sourceField(incoming.source),
  };
}

function operationForInsert(
  incoming: SnapshotReservation | undefined,
): ReservationOp | undefined {
  if (!incoming) {
    return undefined;
  }
  return {
    kind: 'insert',
    row: {
      externalInvoiceId: incoming.externalInvoiceId,
      programAmountMinor: incoming.programAmountMinor,
      ...sourceField(incoming.source),
    },
  };
}

function sourceField(
  source: SourceWrite | undefined,
): { source: SourceWrite } | Record<string, never> {
  return source ? { source } : {};
}
