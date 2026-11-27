# 6. What actually happens

## Reserving an invoice

We learn the program currency first. If the program does not exist, we stop before talking to FX. Then we convert the amount. Only after that do we lock the program.

```mermaid
sequenceDiagram
  participant Client
  participant API
  participant FX
  participant DB
  Client->>API: POST /reservations
  API->>DB: load the program currency
  API->>FX: convert the amount
  API->>DB: begin
  API->>DB: lock the program row
  API->>DB: look for a saved response
  API->>DB: insert reservation, ledger, saved response
  API->>DB: commit
  API-->>Client: 201 and the availability after the reserve
```

The saved response is read after the lock, inside the same transaction. If two identical requests arrive together, the second one waits, then returns the first one's body. It does not get "this invoice is already reserved."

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
  Account->>DB: lock the program and claim the event id
  Account->>Account: compare local rows with asOf
  Account->>DB: write reservation and ledger changes
  Account->>DB: set the reserved total from that running sum
  Account->>DB: mark the event applied
  Account->>DB: commit
  Consumer-->>Kafka: the offset can move forward
```

A brand-new event has no inbox row to lock. The program lock, and the unique event id, stop two deliveries from both applying. An event we already marked failed is locked and then applied again.

If we reserved or released an invoice strictly after `asOf`, that row stays as we left it. The credit limit moves only when the snapshot's limit sequence is newer than the one we stored. The same sequence leaves the limit alone.

If the database is down, the consumer tries briefly and then throws. Kafka keeps the message and sends it again. If the payload can never work, for example a repeated invoice id, we copy the original bytes to the dead-letter topic and only then mark the event failed.
