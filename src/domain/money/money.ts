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

export function impliedRate(
  sourceMinor: bigint,
  sourceExponent: number,
  programMinor: bigint,
  programExponent: number,
): { numerator: bigint; denominator: bigint } {
  if (sourceMinor <= 0n || programMinor <= 0n) {
    throw new Error('impliedRate requires positive amounts');
  }
  const numerator = programMinor * 10n ** BigInt(sourceExponent);
  const denominator = sourceMinor * 10n ** BigInt(programExponent);
  const product = numerator * RATE_SCALE;
  let scaled = product / denominator;
  if ((product % denominator) * 2n >= denominator) {
    scaled += 1n;
  }
  if (scaled > 0n && scaled <= MAX_MINOR) {
    return { numerator: scaled, denominator: RATE_SCALE };
  }
  const divisor = gcd(numerator, denominator);
  const exactNumerator = numerator / divisor;
  const exactDenominator = denominator / divisor;
  if (exactNumerator > MAX_MINOR || exactDenominator > MAX_MINOR) {
    throw new Error('Implied FX rate does not fit a signed 64-bit fraction');
  }
  return { numerator: exactNumerator, denominator: exactDenominator };
}

function gcd(left: bigint, right: bigint): bigint {
  let a = left;
  let b = right;
  while (b !== 0n) {
    [a, b] = [b, a % b];
  }
  return a;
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
