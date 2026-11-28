export const KAFKA_READINESS = Symbol('KAFKA_READINESS');

export type KafkaReadiness = {
  enabled: boolean;
  isReady(): boolean;
};
