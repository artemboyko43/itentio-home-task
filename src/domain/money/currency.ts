const EXPONENTS: Readonly<Record<string, number>> = {
  USD: 2,
  EUR: 2,
  GBP: 2,
  JPY: 0,
  KWD: 3,
};

export function assertCurrency(code: string): string {
  if (!Object.prototype.hasOwnProperty.call(EXPONENTS, code)) {
    throw new Error(`Unknown currency: ${code}`);
  }
  return code;
}

export function currencyExponent(code: string): number {
  return EXPONENTS[assertCurrency(code)];
}
