export class TreasuryMessageError extends Error {
  readonly code: string;
  readonly eventId?: string;

  constructor(code: string, message: string, eventId?: string) {
    super(message);
    this.name = 'TreasuryMessageError';
    this.code = code;
    this.eventId = eventId;
  }
}
