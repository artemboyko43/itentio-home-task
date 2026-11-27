# 11. What is still rough

These are real limits. They are fine for this service. They would not be fine if it held a bank's book.

| Rough edge | Why we left it | What production would add |
|---|---|---|
| Kafka keeps one copy of each record | One laptop | Three replicas, and the producer told to wait for all of them |
| No database backups in the repo | Local data can be recreated | Backups, and a restore you have actually tried |
| Any valid token can release any reservation | There is no real login system here | A check that this caller may touch this program |
| Inbox and saved responses are never deleted | An old retry must stay an old retry | A retention window that is longer than clients retry |
| No trace that follows a request into Kafka | The ledger already stores the request id or the event id | Traces on reserve and on the event id |
| Treasury logs are a JSON string inside the log line | Enough to debug locally | Fields a log system can alert on, especially dead-letter |
| Nothing pages you when the dead-letter topic grows | The `dlq` counter exists | An alert on that counter and on consumer lag |
| The lock, inbox, and retry share one file | They are one transaction's tools | Split them when a second writer appears |
| The version check and the row lock overlap | The version check is cheap, and it saves you if someone later skips the lock | Keep both |
| A snapshot releases a reserve treasury has not ingested, when `reservedAt` is at or before `asOf` | `asOf` is treasury's watermark, not our delivery clock | Treasury sets `asOf` only after it has ingested everything up to that moment, on a clock close to ours |
| A snapshot dated in the future is still applied | Rejecting "the future" needs an agreed clock skew | A bound agreed with treasury |
| `/health/ready` includes the Kafka consumer | One process does both jobs, so a broker problem takes reservations out of rotation. Liveness stays up | A separate consumer process, or a readiness check that ignores Kafka |
| A dead-letter copy can be written twice | The inbox row is written after the copy. If that write fails, Kafka delivers the message again | Operators treat the dead-letter topic as at least once |

A large snapshot still holds the program lock until it finishes. We load the active rows, anything released after `asOf`, and the invoices the snapshot names. We do not load every old release. Writing those changes in batches is future work. The result would be the same.
