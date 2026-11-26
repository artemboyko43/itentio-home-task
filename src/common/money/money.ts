const MAX_MINOR = (1n << 63n) - 1n;

export function parseMinor(input: unknown): bigint {
  if (typeof input !== 'string' || !/^[0-9]+$/.test(input)) {
    throw new Error('Amount must be a string of minor-unit digits');
  }
  const value = BigInt(input);
  if (value > MAX_MINOR) {
    throw new Error('Amount exceeds signed 64-bit range');
  }
  return value;
}

export function formatMinor(value: bigint): string {
  return value.toString();
}

export function ceilDiv(numerator: bigint, denominator: bigint): bigint {
  if (numerator < 0n || denominator <= 0n) {
    throw new Error(
      'ceilDiv requires a non-negative numerator and a positive denominator',
    );
  }
  return (numerator + denominator - 1n) / denominator;
}

export function convert(
  source: bigint,
  numerator: bigint,
  denominator: bigint,
): bigint {
  if (source < 0n || numerator <= 0n || denominator <= 0n) {
    throw new Error(
      'convert requires a non-negative source amount and a positive rate',
    );
  }
  const amount = ceilDiv(source * numerator, denominator);
  if (amount > MAX_MINOR) {
    throw new Error('Converted amount exceeds signed 64-bit range');
  }
  return amount;
}
