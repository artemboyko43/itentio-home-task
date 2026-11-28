import { randomUUID } from 'node:crypto';

type HeaderValue = string | string[] | undefined;

export function resolveRequestId(
  headers: Record<string, HeaderValue>,
  setHeader: (name: string, value: string) => void,
): string {
  const raw = headers['x-request-id'];
  const incoming = Array.isArray(raw) ? raw[0] : raw;
  const candidate = incoming?.trim();
  const requestId =
    candidate && /^[\w-]{1,128}$/.test(candidate) ? candidate : randomUUID();
  setHeader('X-Request-Id', requestId);
  return requestId;
}

export function correlationIdFrom(request: { id?: unknown }): string {
  return typeof request.id === 'string' && request.id.length > 0
    ? request.id
    : randomUUID();
}
