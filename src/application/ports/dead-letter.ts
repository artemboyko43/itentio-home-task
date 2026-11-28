export const DLQ_PUBLISHER = Symbol('DLQ_PUBLISHER');

export type DlqMessage = {
  key: string | null;
  value: Buffer;
  headers: Record<string, string>;
};

// Copies a message that can never be applied to the dead-letter topic. It
// throws when the copy did not land, so the message is delivered again.
export interface DlqPublisher {
  publish(message: DlqMessage): Promise<void>;
}
