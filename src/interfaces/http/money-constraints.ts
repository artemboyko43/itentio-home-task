import {
  Validate,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
} from 'class-validator';
import { assertCurrency } from '../../domain/money/currency';
import { parseMinor } from '../../domain/money/money';

@ValidatorConstraint({ name: 'minorAmount', async: false })
export class MinorAmountConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    try {
      parseMinor(value);
      return true;
    } catch {
      return false;
    }
  }

  defaultMessage(): string {
    return 'Amount must be a string of minor-unit digits';
  }
}

@ValidatorConstraint({ name: 'knownCurrency', async: false })
export class KnownCurrencyConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    if (typeof value !== 'string') {
      return false;
    }
    try {
      assertCurrency(value);
      return true;
    } catch {
      return false;
    }
  }

  defaultMessage(): string {
    return 'currency must be a supported ISO 4217 code';
  }
}

export function IsMinorAmount(): PropertyDecorator {
  return Validate(MinorAmountConstraint);
}

@ValidatorConstraint({ name: 'positiveMinorAmount', async: false })
export class PositiveMinorAmountConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    try {
      return parseMinor(value) > 0n;
    } catch {
      return false;
    }
  }

  defaultMessage(): string {
    return 'Amount must be a string of minor-unit digits greater than zero';
  }
}

export function IsPositiveMinorAmount(): PropertyDecorator {
  return Validate(PositiveMinorAmountConstraint);
}

export function IsKnownCurrency(): PropertyDecorator {
  return Validate(KnownCurrencyConstraint);
}
