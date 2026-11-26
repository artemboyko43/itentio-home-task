import { resolveRequestId } from './request-id';

describe('resolveRequestId', () => {
  it('keeps a caller-supplied request id', () => {
    const setHeader = jest.fn();

    const requestId = resolveRequestId({ 'x-request-id': 'req-1' }, setHeader);

    expect(requestId).toBe('req-1');
    expect(setHeader).toHaveBeenCalledWith('X-Request-Id', 'req-1');
  });

  it('generates a request id when the header is absent', () => {
    const requestId = resolveRequestId({}, jest.fn());

    expect(requestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
  });
});
