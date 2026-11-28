# 10. The cases that must keep working

A fast wrong balance is a failure. Correctness comes first. After that, we care that a treasury problem is visible, because a feed that fails quietly looks like a healthy balance.

| If this happens | You should see |
|---|---|
| Fifty reserves at once, and only ten fit | Ten succeed. Forty get `409`. One ledger row per success |
| The same reserve key and body again | The same reservation id. No second ledger row |
| Release of the 100.00 EUR example | Availability goes up by `10855` |
| Reserve of ¥1,000,000 on a USD program | The program holds `670000` |
| Release again with a new key | `200`, and still one `RELEASE` row |
| Treasury cuts the limit below what is already reserved | The reservations stay. A new reserve of `1` fails |
| A snapshot from before a local reserve | That reserve stays |
| A newer snapshot whose `asOf` is older than the one we stored | Balances stay as they are |
| A snapshot whose limit sequence is older | Reservations still update. The limit does not go backwards |
| The same treasury event id again | The reserved total does not change |
| A snapshot that lists the same invoice twice | Balances untouched, message dead-lettered, inbox `FAILED` |
| Postgres down longer than the short retry | The message stays on its topic |
| The dead-letter topic cannot be written | No inbox row. Kafka delivers the message again |
| Kafka down when the process starts | Readiness stays down. The process retries the connection |
| The dead-letter producer could not connect at startup | The next poison message connects it, then goes to the dead-letter topic |
| The connection pool is busy for a moment | The message stays on its topic. It is not dead-lettered |
| A sequence past 64 bits | Dead-lettered once, inbox `FAILED` with no sequence, the consumer moves on |
| A payload that carries U+0000 | Applied, or marked failed, with the character dropped. It does not loop |
| A snapshot of 5000 invoices | Applied in well under the 20-second transaction timeout |
| A snapshot that changes an invoice's amount | One `ADJUST` row. The stored rate follows the new amount |
| A snapshot that changes the limit | `LIMIT_SET` comes first in `seq` order |
| A limit update or a snapshot for a program we do not hold | Dead-lettered with `PROGRAM_NOT_FOUND`, inbox `FAILED`. No program is created |
| A replay after the FX pair was removed | The saved `201` body |
| The same key with `"010000"` and then `"10000"` | One reservation |
| Any `/v1` route, `/health/ready`, or `/metrics` without a token | `401` |
| The domain or the application imports NestJS, Prisma, Kafka, zod, or an adapter | `npm run lint` fails |
| A use case runs against an in-memory store | Reserve, release, and snapshot keep the same rules as against Postgres |
| `/health/live` without a token | `200` |
| `GET /v1/programs` page by page | Every program once, newest first. A bad cursor or a limit over 100 is `400` |
| Twenty reserves race a snapshot on one program | All succeed. The reserved total equals the active rows, and every ledger row continues the running total of the one before |
| Someone runs `UPDATE` or `DELETE` on the ledger | The database refuses, and the rows stay as they were |
| The reservation list with `?status=ACTIVE` or `RELEASED` | Only those rows. An unknown status is `400` |
| The service runs with `NODE_ENV=production` | No Swagger pages |
| A snapshot dated after the service clock | Applied, as [the risks page](11-risks-and-technical-debt.md) says. A later snapshot cannot move `asOf` back |

Tests cover these, except the live "broker is down" case. That one is the reconnect loop and the thrown retryable error.
