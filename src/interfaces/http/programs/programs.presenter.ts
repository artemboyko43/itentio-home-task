import { formatMinor } from '../../../domain/money/money';
import type { Program } from '../../../domain/records';

export type ProgramView = {
  id: string;
  name: string;
  currency: string;
  status: Program['status'];
  creditLimitMinor: string;
  reservedMinor: string;
  availableMinor: string;
  createdAt: string;
};

export type AvailabilityView = {
  programId: string;
  currency: string;
  status: Program['status'];
  creditLimitMinor: string;
  reservedMinor: string;
  availableMinor: string;
  asOf: string;
};

export function presentProgram(program: Program): ProgramView {
  return {
    id: program.id,
    name: program.name,
    currency: program.currency,
    status: program.status,
    ...minorAmounts(program),
    createdAt: program.createdAt.toISOString(),
  };
}

export function presentAvailability(program: Program): AvailabilityView {
  return {
    programId: program.id,
    currency: program.currency,
    status: program.status,
    ...minorAmounts(program),
    asOf: program.updatedAt.toISOString(),
  };
}

function minorAmounts(program: Program): {
  creditLimitMinor: string;
  reservedMinor: string;
  availableMinor: string;
} {
  return {
    creditLimitMinor: formatMinor(program.creditLimitMinor),
    reservedMinor: formatMinor(program.reservedMinor),
    availableMinor: formatMinor(
      program.creditLimitMinor - program.reservedMinor,
    ),
  };
}
