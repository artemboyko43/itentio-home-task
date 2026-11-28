import { insufficientCapacity, programNotActive } from '../errors';
import type { ProgramStatus } from '../records';

// The part of a program that a balance change reads. A row the store has
// locked looks like this.
export type ProgramBalance = {
  id: string;
  currency: string;
  creditLimitMinor: bigint;
  reservedMinor: bigint;
  status: ProgramStatus;
  version: number;
};

// Availability can go negative after treasury cuts the limit.
export function availableMinor(program: {
  creditLimitMinor: bigint;
  reservedMinor: bigint;
}): bigint {
  return program.creditLimitMinor - program.reservedMinor;
}

export function assertActive(program: {
  id: string;
  status: ProgramStatus;
}): void {
  if (program.status !== 'ACTIVE') {
    throw programNotActive(program.id);
  }
}

// The reserved total after holding `amount` more. Refuses when it does not fit.
export function reserveOn(program: ProgramBalance, amount: bigint): bigint {
  const available = availableMinor(program);
  if (available < amount) {
    throw insufficientCapacity(program.id, available, amount);
  }
  return program.reservedMinor + amount;
}

// The reserved total after giving `amount` back. A total below zero means the
// books have drifted, which is a bug, not a refusal.
export function releaseFrom(
  program: ProgramBalance,
  amount: bigint,
): { reservedAfter: bigint } | { drifted: true } {
  const reservedAfter = program.reservedMinor - amount;
  return reservedAfter < 0n ? { drifted: true } : { reservedAfter };
}
