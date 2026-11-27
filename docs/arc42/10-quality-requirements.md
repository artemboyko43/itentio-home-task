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

Tests cover these, except the live "broker is down" case. That one is the reconnect loop and the thrown retryable error.
