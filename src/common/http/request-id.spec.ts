import { resolveRequestId } from './request-id';

describe('resolveRequestId', () => {
  it('keeps a caller-supplied request id', () => {
    const setHeader = jest.fn();

    const requestId = resolveRequestId({ 'x-request-id': 'req-1' }, setHeader);

    expect(requestId).toBe('req-1');
    expect(setHeader).toHaveBeenCalledWith('X-Request-Id', 'req-1');
  });

  it('replaces a request id that is not a short token', () => {
    const setHeader = jest.fn();

    const tooLong = resolveRequestId(
      { 'x-request-id': 'x'.repeat(129) },
      setHeader,
    );
    const spaced = resolveRequestId(
      { 'x-request-id': 'hello world' },
      setHeader,
    );

    expect(tooLong).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    expect(spaced).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    expect(tooLong).not.toBe(spaced);
  });

  it('generates a request id when the header is absent', () => {
    const requestId = resolveRequestId({}, jest.fn());

    expect(requestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
  });
});
