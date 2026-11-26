import { createHash } from 'node:crypto';
import { hashRequest } from './idempotency';

describe('hashRequest', () => {
  it('is stable across key order and contains no whitespace', () => {
    const expected = createHash('sha256')
      .update('{"a":1,"b":{"c":3,"d":2}}', 'utf8')
      .digest('hex');

    expect(hashRequest({ b: { d: 2, c: 3 }, a: 1 })).toBe(expected);
    expect(hashRequest({ a: 1, b: { c: 3, d: 2 } })).toBe(expected);
    expect(hashRequest({ a: 1 })).not.toBe(hashRequest({ a: 2 }));
  });
});
