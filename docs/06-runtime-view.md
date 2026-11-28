# 6. What actually happens

## Reserving an invoice

First we look for a saved response to this key. If there is one, we return it at once, so a replay does not depend on today's FX rate. Then we learn the program currency. If the program does not exist, we stop before talking to FX. Then we convert the amount. Only after that do we lock the program.

```mermaid
sequenceDiagram
  participant Client
  participant Controller as ReservationsController
  participant UseCase as ReserveInvoice
  participant FX as FxQuoter
  participant Store as AccountStore
  Client->>Controller: POST /reservations
  Controller->>UseCase: execute
  UseCase->>Store: look for a saved reply
  UseCase->>Store: load the program currency
  UseCase->>FX: convert the amount
  UseCase->>Store: begin
  UseCase->>Store: lock the program row
  UseCase->>Store: look for a saved reply again
  UseCase->>Store: insert reservation, ledger, saved reply
  UseCase->>Store: commit
  UseCase-->>Controller: created, and the body
  Controller-->>Client: 201 and the availability after the reserve
```

`ReserveInvoice` decides everything: whether the program is active, whether the amount fits, what the ledger row says. `AccountStore` only stores. Its Prisma adapter runs each step as SQL in one transaction.

The saved response is read again after the lock, inside the same transaction. If two identical requests arrive together, the second one waits, then returns the first one's body. It does not get "this invoice is already reserved."

Release follows the same shape. We subtract the program amount we stored, not a new conversion. Releasing the EUR example puts `10855` back. A second release, with a new key, returns the released reservation and does not write another ledger row.

## A treasury snapshot

```mermaid
sequenceDiagram
  participant Kafka
  participant Consumer as TreasuryConsumer
  participant Handler as TreasuryHandler
  participant UseCase as ApplySnapshot
  participant Plan as planSnapshot
  participant Store as AccountStore
  Kafka->>Consumer: snapshot message
  Consumer->>Handler: parse and route by topic
  Handler->>UseCase: execute
  UseCase->>Store: begin
  UseCase->>Store: claim the event id, lock the program
  UseCase->>Plan: compare local rows with asOf
  Plan-->>UseCase: inserts, releases, updates, ledger rows
  UseCase->>Store: write the plan, 1000 rows a statement
  UseCase->>Store: set the reserved total from that running sum
  UseCase->>Store: mark the event applied
  UseCase->>Store: commit
  Consumer-->>Kafka: the offset can move forward
```

`planSnapshot` is a pure function in the domain. It works out every change before anything is written, so it is tested without a database.

A brand-new event has no inbox row to lock. The program lock, and the unique event id, stop two deliveries from both applying. An event we already marked failed is locked and then applied again.

If we reserved or released an invoice strictly after `asOf`, that row stays as we left it. The credit limit moves only when the snapshot's limit sequence is newer than the one we stored. The same sequence leaves the limit alone.

When the limit changes, its `LIMIT_SET` row is written first. The reservation rows after it carry the new limit. Read in `seq` order, the ledger never shows a limit before the row that set it.

The reservation changes are planned in memory, then written as a few statements of up to 1000 rows: inserts, releases, and one bulk update for adjusted and reopened rows. The largest snapshot allowed, 5000 invoices, takes well under a second on a laptop. Writing one row at a time took about 17 seconds, too close to the 20-second transaction timeout.

If the database is down, or its connection pool is busy, the consumer tries briefly and then throws. Kafka keeps the message and sends it again. If the payload can never work, for example a repeated invoice id, a sequence past 64 bits, or a program we do not hold, we copy the original bytes to the dead-letter topic and only then mark the event failed.
