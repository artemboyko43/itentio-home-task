# 6. What actually happens

## Reserving an invoice

First we look for a saved response to this key. If there is one, we return it at once, so a replay does not depend on today's FX rate. Then we learn the program currency. If the program does not exist, we stop before talking to FX. Then we convert the amount. Only after that do we lock the program.

```mermaid
sequenceDiagram
  participant Client
  participant API
  participant FX
  participant DB
  Client->>API: POST /reservations
  API->>DB: look for a saved response
  API->>DB: load the program currency
  API->>FX: convert the amount
  API->>DB: begin
  API->>DB: lock the program row
  API->>DB: look for a saved response again
  API->>DB: insert reservation, ledger, saved response
  API->>DB: commit
  API-->>Client: 201 and the availability after the reserve
```

The saved response is read again after the lock, inside the same transaction. If two identical requests arrive together, the second one waits, then returns the first one's body. It does not get "this invoice is already reserved."

Release follows the same shape. We subtract the program amount we stored, not a new conversion. Releasing the EUR example puts `10855` back. A second release, with a new key, returns the released reservation and does not write another ledger row.

## A treasury snapshot

```mermaid
sequenceDiagram
  participant Kafka
  participant Consumer
  participant Account
  participant DB
  Kafka->>Consumer: snapshot message
  Consumer->>Account: apply it
  Account->>DB: begin
  Account->>DB: claim the event id, create the program if it is new, lock it
  Account->>Account: compare local rows with asOf
  Account->>DB: write reservation and ledger changes, 1000 rows a statement
  Account->>DB: set the reserved total from that running sum
  Account->>DB: mark the event applied
  Account->>DB: commit
  Consumer-->>Kafka: the offset can move forward
```

A brand-new event has no inbox row to lock. The program lock, and the unique event id, stop two deliveries from both applying. An event we already marked failed is locked and then applied again.

If we reserved or released an invoice strictly after `asOf`, that row stays as we left it. The credit limit moves only when the snapshot's limit sequence is newer than the one we stored. The same sequence leaves the limit alone.

When the limit changes, its `LIMIT_SET` row is written first. The reservation rows after it carry the new limit. Read in `seq` order, the ledger never shows a limit before the row that set it.

The reservation changes are planned in memory, then written as a few statements of up to 1000 rows: inserts, releases, and one bulk update for adjusted and reopened rows. The largest snapshot allowed, 5000 invoices, takes well under a second on a laptop. Writing one row at a time took about 17 seconds, too close to the 20-second transaction timeout.

If the database is down, or its connection pool is busy, the consumer tries briefly and then throws. Kafka keeps the message and sends it again. If the payload can never work, for example a repeated invoice id or a sequence past 64 bits, we copy the original bytes to the dead-letter topic and only then mark the event failed.
