# 5. The code, by folder

HTTP handlers and the Kafka loop do not do balance math. They call `CapacityAccountService`. That class is short. The real work sits in the files next to it.

```mermaid
flowchart TB
  subgraph http [HTTP]
    programs[programs]
    reservations[reservations]
    ledger[ledger]
  end
  subgraph feed [Kafka]
    consumer[consumer]
    handler[handler]
    reconcile[reconcile]
  end
  account[CapacityAccountService]
  reads[reads]
  reservationAccount[reserve and release]
  treasuryAccount[limits and snapshots]
  support[lock, inbox, retry]
  fx[FX rates]
  pg[(PostgreSQL)]

  programs --> account
  reservations --> account
  ledger --> account
  consumer --> handler
  handler --> account
  account --> reads
  account --> reservationAccount
  account --> treasuryAccount
  reservationAccount --> support
  treasuryAccount --> support
  treasuryAccount --> reconcile
  reads --> pg
  reservationAccount --> fx
  reservationAccount --> pg
  treasuryAccount --> pg
```

| Folder or file | What you open it for |
|---|---|
| `src/capacity/capacity-account.service.ts` | The public methods, and the reserve metrics |
| `src/capacity/capacity-reads.ts` | Creating a program, lists, quotes |
| `src/capacity/reservation-account.ts` | Reserve and release |
| `src/capacity/treasury-account.ts` | Applying a limit update or a snapshot, and writing a snapshot in batches |
| `src/capacity/account.support.ts` | The row lock, the inbox, saved HTTP responses, retries |
| `src/treasury/reconcile.ts` | The pure rules: what a snapshot changes, and when a limit is too old |
| `src/treasury/treasury.consumer.ts` | The Kafka loop, and which errors are poison and which are retried |
| `src/treasury/dlq-publisher.ts` | The dead-letter producer. It connects again on demand |
| `src/treasury/storable-json.ts` | Making a payload safe to store in Postgres |
| `src/common/money` | Parsing amounts and rounding a conversion up |
| `src/fx` | The seeded rates |

The account used to be one 1,500-line class. It is the same behavior, split by job, so a reserve is not hiding under a snapshot. The lock, the inbox, and the retry stayed together in `account.support.ts` because they belong to the same transaction.
