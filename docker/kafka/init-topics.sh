#!/bin/sh
set -eu
BOOTSTRAP="${KAFKA_BOOTSTRAP:-kafka:29092}"

echo "waiting for kafka at ${BOOTSTRAP}"
until /opt/kafka/bin/kafka-topics.sh --bootstrap-server "${BOOTSTRAP}" --list >/dev/null 2>&1; do
  sleep 2
done

for topic in treasury.capacity.updates treasury.capacity.reconciliations treasury.capacity.dlq; do
  /opt/kafka/bin/kafka-topics.sh --bootstrap-server "${BOOTSTRAP}" \
    --create --if-not-exists \
    --topic "${topic}" \
    --partitions 3 \
    --replication-factor 1
done

echo "topics ready"
