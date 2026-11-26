import type { CapacityLedgerEntry } from '@prisma/client';
import { formatMinor } from '../common/money/money';

export type LedgerEntryView = {
  id: string;
  programId: string;
  reservationId: string | null;
  type: CapacityLedgerEntry['type'];
  reservedDeltaMinor: string;
  reservedAfterMinor: string;
  limitAfterMinor: string;
  actorSubject: string;
  correlationId: string;
  metadata: CapacityLedgerEntry['metadata'];
  createdAt: string;
};

export type LedgerPage = {
  data: LedgerEntryView[];
  nextCursor: string | null;
};

export function presentLedgerEntry(
  entry: CapacityLedgerEntry,
  createdAt: string,
): LedgerEntryView {
  return {
    id: entry.id,
    programId: entry.programId,
    reservationId: entry.reservationId,
    type: entry.type,
    reservedDeltaMinor: formatMinor(entry.reservedDeltaMinor),
    reservedAfterMinor: formatMinor(entry.reservedAfterMinor),
    limitAfterMinor: formatMinor(entry.limitAfterMinor),
    actorSubject: entry.actorSubject,
    correlationId: entry.correlationId,
    metadata: entry.metadata,
    createdAt,
  };
}
