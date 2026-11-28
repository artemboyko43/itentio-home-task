# 11. What is still rough

These are real limits. They are fine for this service. They would not be fine if it held a bank's book.

| Rough edge | Why we left it | What production would add |
|---|---|---|
| Kafka keeps one copy of each record | One laptop | Three replicas, and the producer told to wait for all of them |
| No database backups in the repo | Local data can be recreated | Backups, and a restore you have actually tried |
| `/health/live` answers without a token, although the task says every endpoint must be authenticated | A liveness probe must reach the process even when login is broken. The answer carries no data | Keep it, or move it to an internal port that only the cluster can reach |
| Swagger answers without a token outside production | A browser cannot send a bearer token to open the page | Run with `NODE_ENV=production`, which turns it off |
| Prometheus and the readiness probe need a token | Readiness and metrics now sit behind the same JWT | A long-lived service token for them, rotated like any other secret. The dev token lasts 12 hours |
| Any valid token can release any reservation | There is no real login system here | A check that this caller may touch this program |
| Inbox and saved responses are never deleted | An old retry must stay an old retry | A retention window that is longer than clients retry |
| No trace that follows a request into Kafka | The ledger already stores the request id or the event id | Traces on reserve and on the event id |
| Treasury logs are a JSON string inside the log line | Enough to debug locally | Fields a log system can alert on, especially dead-letter |
| Nothing pages you when the dead-letter topic grows | The `dlq` counter exists | An alert on that counter and on consumer lag |
| The `AccountStore` port is wide | One transaction touches programs, reservations, the ledger, saved replies, and the inbox, so one port carries all of them | Split it into smaller ports if a second kind of store appears |
| Each use case is wired by hand in `src/bootstrap/core.module.ts` | The core does not use Nest decorators, so Nest cannot build it alone | Keep the wiring in that one file; it is the price of a framework-free core |
| The version check and the row lock overlap | The version check is cheap, and it saves you if someone later skips the lock | Keep both |
| A snapshot releases a reserve treasury has not ingested, when `reservedAt` is at or before `asOf` | `asOf` is treasury's watermark, not our delivery clock | Treasury sets `asOf` only after it has ingested everything up to that moment, on a clock close to ours |
| A snapshot dated in the future is still applied | Rejecting "the future" needs an agreed clock skew | A bound agreed with treasury |
| `/health/ready` includes the Kafka consumer | One process does both jobs, so a broker problem takes reservations out of rotation. Liveness stays up | A separate consumer process, or a readiness check that ignores Kafka |
| A dead-letter copy can be written twice | The inbox row is written after the copy. If that write fails, Kafka delivers the message again | Operators treat the dead-letter topic as at least once |
| Treasury has to use the program id our API returned | Programs come only from `POST /v1/programs`, and we pick the id. A message for any other id is dead-lettered | An agreed id that treasury sends when the program is opened, or an explicit "open program" event, if treasury must create programs |
| An error we do not recognise dead-letters the message | A message that can never succeed must not block its partition | Alert on the `dlq` counter. Replay a message that failed for a reason that was not its fault |
| U+0000 is dropped from a stored treasury payload | Postgres cannot store it, and the message must still be recorded | Keep the original bytes elsewhere if an audit needs them exactly. The dead-letter copy already keeps them |
| Treasury-set reservations store an implied rate | Treasury sends amounts, not rates | A rate field in the treasury contract, if the rate it used matters |

A large snapshot still holds the program lock until it finishes. We load the active rows, anything released after `asOf`, and the invoices the snapshot names. We do not load every old release. The changes go out in batches of 1000 rows, so the largest snapshot allowed, 5000 invoices, holds the lock for well under a second on a laptop. Raising that limit needs a new measurement against the 20-second transaction timeout.
