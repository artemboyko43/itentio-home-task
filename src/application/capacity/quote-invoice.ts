import { programNotFound } from '../../domain/errors';
import { formatMinor, formatRate } from '../../domain/money/money';
import { assertActive, availableMinor } from '../../domain/program/program';
import type { FxQuoter } from '../fx-quoter';
import type { AccountStore } from '../ports/account-store';
import type { Clock } from '../ports/clock';
import type { QuoteView } from '../views';

// What an invoice would cost, and whether it fits. Nothing is reserved.
export class QuoteInvoice {
  constructor(
    private readonly store: AccountStore,
    private readonly fx: FxQuoter,
    private readonly clock: Clock,
  ) {}

  async execute(input: {
    programId: string;
    sourceCurrency: string;
    sourceAmountMinor: bigint;
  }): Promise<QuoteView> {
    const program = await this.store.findProgram(input.programId);
    if (!program) {
      throw programNotFound(input.programId);
    }
    assertActive(program);
    const quoted = await this.fx.quote(
      input.sourceCurrency,
      program.currency,
      input.sourceAmountMinor,
      this.clock(),
    );
    const available = availableMinor(program);
    return {
      indicative: true,
      programId: program.id,
      programCurrency: program.currency,
      sourceAmountMinor: formatMinor(input.sourceAmountMinor),
      sourceCurrency: input.sourceCurrency,
      programAmountMinor: formatMinor(quoted.programAmountMinor),
      fxRate: formatRate(quoted.numerator, quoted.denominator),
      fxAsOf: quoted.asOf.toISOString(),
      availableMinor: formatMinor(available),
      sufficient: available >= quoted.programAmountMinor,
    };
  }
}
