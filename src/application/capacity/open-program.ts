import { randomUUID } from 'node:crypto';
import { knownCurrency } from '../../domain/money/fx';
import { formatMinor } from '../../domain/money/money';
import type { Program } from '../../domain/records';
import type { AccountStore } from '../ports/account-store';

export type OpenProgramInput = {
  name: string;
  currency: string;
  creditLimitMinor: bigint;
  actorSubject: string;
  correlationId: string;
};

// A new program starts with its limit and nothing reserved. The first ledger
// row records that limit.
export class OpenProgram {
  constructor(private readonly store: AccountStore) {}

  execute(input: OpenProgramInput): Promise<Program> {
    const currency = knownCurrency(input.currency);
    return this.store.inTransaction(async (tx) => {
      const program = await tx.createProgram({
        id: randomUUID(),
        name: input.name,
        currency,
        creditLimitMinor: input.creditLimitMinor,
      });
      await tx.appendLedger([
        {
          id: randomUUID(),
          programId: program.id,
          type: 'LIMIT_SET',
          reservedDeltaMinor: 0n,
          reservedAfterMinor: 0n,
          limitAfterMinor: input.creditLimitMinor,
          actorSubject: input.actorSubject,
          correlationId: input.correlationId,
          metadata: { creditLimitMinor: formatMinor(input.creditLimitMinor) },
        },
      ]);
      return program;
    });
  }
}
