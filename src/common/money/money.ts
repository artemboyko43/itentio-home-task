const MAX_MINOR = (1n << 63n) - 1n;
export const RATE_SCALE = 10n ** 12n;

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

export function convertAcross(
  sourceMinor: bigint,
  numerator: bigint,
  denominator: bigint,
  sourceExponent: number,
  programExponent: number,
): bigint {
  if (!Number.isInteger(sourceExponent) || !Number.isInteger(programExponent)) {
    throw new Error('convertAcross requires integer currency exponents');
  }
  const delta = programExponent - sourceExponent;
  if (delta >= 0) {
    return convert(sourceMinor, numerator * 10n ** BigInt(delta), denominator);
  }
  return convert(sourceMinor, numerator, denominator * 10n ** BigInt(-delta));
}

export function formatRate(numerator: bigint, denominator: bigint): string {
  if (numerator <= 0n || denominator <= 0n) {
    throw new Error('formatRate requires a positive rational');
  }
  const product = numerator * RATE_SCALE;
  let scaled = product / denominator;
  const remainder = product % denominator;
  if (remainder * 2n >= denominator) {
    scaled += 1n;
  }
  const digits = scaled.toString().padStart(13, '0');
  return `${digits.slice(0, -12)}.${digits.slice(-12)}`;
}
