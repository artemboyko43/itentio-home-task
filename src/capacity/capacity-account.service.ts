import { HttpStatus, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Program } from '@prisma/client';
import { DomainException } from '../common/errors/domain.exception';
import { assertCurrency } from '../common/money/currency';
import { formatMinor } from '../common/money/money';
import { PrismaService } from '../prisma/prisma.service';

export type OpenProgram = {
  name: string;
  currency: string;
  creditLimitMinor: bigint;
  actorSubject: string;
  correlationId: string;
};

@Injectable()
export class CapacityAccountService {
  constructor(private readonly prisma: PrismaService) {}

  async openProgram(input: OpenProgram): Promise<Program> {
    const currency = knownCurrency(input.currency);
    const creditLimitMinor = input.creditLimitMinor;

    return this.prisma.$transaction(async (tx) => {
      const program = await tx.program.create({
        data: {
          id: randomUUID(),
          name: input.name,
          currency,
          creditLimitMinor,
        },
      });
      await tx.capacityLedgerEntry.create({
        data: {
          id: randomUUID(),
          programId: program.id,
          type: 'LIMIT_SET',
          reservedDeltaMinor: 0n,
          reservedAfterMinor: 0n,
          limitAfterMinor: creditLimitMinor,
          actorSubject: input.actorSubject,
          correlationId: input.correlationId,
          metadata: { creditLimitMinor: formatMinor(creditLimitMinor) },
        },
      });
      return program;
    });
  }

  async getProgram(id: string): Promise<Program> {
    const program = await this.prisma.program.findUnique({ where: { id } });
    if (!program) {
      throw new DomainException(
        HttpStatus.NOT_FOUND,
        'NOT_FOUND',
        'Not found',
        `Program ${id} was not found.`,
      );
    }
    return program;
  }
}

function knownCurrency(code: string): string {
  try {
    return assertCurrency(code);
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'Unknown currency';
    throw new DomainException(
      HttpStatus.BAD_REQUEST,
      'VALIDATION_ERROR',
      'Validation error',
      detail,
    );
  }
}
