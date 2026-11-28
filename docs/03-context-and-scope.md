# 3. Who talks to it

Approval does not send us the invoice PDF. It sends an invoice id and an amount. Later it tells us the invoice was repaid. Treasury sends limit changes and a full list of what it believes was outstanding at one moment.

```mermaid
flowchart LR
  approval[Invoice approval and repayment]
  treasury[Treasury]
  service[capacity-service]
  approval -->|reserve and release| service
  treasury -->|limits and snapshots| service
  service -->|availability and ledger| approval
```

Under the hood those calls land on HTTP and Kafka, and the balance is stored in Postgres.

```mermaid
flowchart LR
  approval[HTTP clients]
  treasury[Treasury producer]
  service[capacity-service]
  pg[(PostgreSQL)]
  broker[Kafka]
  approval -->|JSON| service
  treasury -->|updates and snapshots| broker
  broker -->|we consume| service
  service -->|messages we cannot apply| broker
  service -->|one transaction per change| pg
```

| Who | How they reach us | What we do |
|---|---|---|
| Approval and repayment | HTTP `/v1` | Reserve, release, and read |
| Treasury | Two Kafka topics | Apply a message only when its sequence is newer. A message for a program we do not hold goes to the dead-letter topic |
| Operators | `/health/live` with no token, `/health/ready` and `/metrics` with a token | No business data on these |
| Dead-letter topic | `treasury.capacity.dlq` | A copy of a message that can never succeed |

We do not approve invoices, pay suppliers, release part of an invoice, or speak gRPC or GraphQL. There is no Redis and no real login system in this repo.
