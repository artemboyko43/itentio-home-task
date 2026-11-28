import { parseEnvelope, parseLimitPayload } from './limit-update';
import { TreasuryMessageError } from './treasury-message.error';

const eventId = '3b1f0a2c-1111-4222-8333-444455556666';
const programId = '0f3c1c2e-7b2a-4e3a-9c1d-6b5a8e2f4d10';

function envelope(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    eventId,
    schemaVersion: 1,
    sequence: '1055',
    occurredAt: '2026-11-26T10:00:00.000Z',
    programId,
    payload: {
      currency: 'USD',
      creditLimitMinor: '1200000000',
      status: 'ACTIVE',
    },
    ...overrides,
  };
}

describe('limit update messages', () => {
  it('parses a version 1 envelope and payload', () => {
    const message = envelope();
    const parsed = parseEnvelope(message);

    expect(parsed.sequence).toBe(1055n);
    expect(parseLimitPayload(parsed.payload, parsed.eventId)).toEqual({
      currency: 'USD',
      creditLimitMinor: 1200000000n,
      status: 'ACTIVE',
    });
  });

  it('rejects a schema version other than 1 and keeps the event id', () => {
    expect(() => parseEnvelope(envelope({ schemaVersion: 2 }))).toThrow(
      TreasuryMessageError,
    );
    try {
      parseEnvelope(envelope({ schemaVersion: 2 }));
    } catch (error) {
      expect(error).toMatchObject({
        code: 'VALIDATION_ERROR',
        eventId,
      });
    }
  });

  it('rejects an unknown currency before a program is created', () => {
    const parsed = parseEnvelope(
      envelope({
        payload: {
          currency: 'XXX',
          creditLimitMinor: '1000',
          status: 'ACTIVE',
        },
      }),
    );

    expect(() => parseLimitPayload(parsed.payload, parsed.eventId)).toThrow(
      TreasuryMessageError,
    );
  });
});
