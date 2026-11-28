# 8. Money, durability, and what you can see

## Money

We store whole minor units as `bigint`. `10000` EUR means 100.00 euro. Callers send and receive those amounts as strings.

A conversion uses a major-unit fraction, then scales it by the difference in decimal places, and rounds up. Yen has no decimal places and dollars have two, so ¥1,000,000 (`1000000`) at `0.0067` reserves `670000` USD cents, which is 6,700.00 dollars. We save the fraction and the time it was quoted. Releasing the invoice uses the saved program amount. Same-currency amounts use a 1:1 fraction, stamped with the service clock, and do not look up a rate.

Treasury sends program amounts, not rates. When a snapshot inserts a reservation, changes its amount, or names a new source amount, we store the ratio of the two amounts as the rate, dated `asOf`. `25000` EUR held as `27138` USD is stored as `1.085520000000`, so the row still explains itself. A reopen at the same amount keeps the rate that was quoted. With no source amount, the source is the program amount and the rate is 1.

## What "saved" means

A change counts when Postgres commits.

| What happened | What is now safe |
|---|---|
| Reserve or release | The reservation, the ledger row, the new reserved total, and the HTTP body we will replay |
| Limit update or snapshot | The program, the reservation changes, the ledger rows, and an inbox row that says applied |
| A treasury message we can never apply | The original bytes on the dead-letter topic, then an inbox row that says failed |
| Postgres was briefly down | Nothing new in the database. Kafka still has the message |

You cannot update or delete a ledger row. Tests clear the table with `TRUNCATE`, which the database allows. Order in the ledger is `seq`, not the clock. Each insert takes its own timestamp, so rows written together can differ by a few milliseconds, and two timestamps can also be equal.

Kafka may deliver a message more than once. The inbox key is the event id, so a second copy of an applied event does nothing. A failed event can be applied later. That is how you replay a dead-letter message after a fix.

A treasury error is either about the message or about the moment. These leave the message on its topic, to be delivered again:
- a lost or refused connection;
- a timeout;
- a busy connection pool (`P2024`, `P2028`);
- a deadlock or a serialization failure.

Everything else is poison: it goes to the dead-letter topic and the inbox row says failed. An error we do not recognise counts as poison, because a message that can never succeed must not block its partition.

The Prisma adapter makes this decision possible without the consumer knowing Prisma. It turns its own errors into store errors: a unique-key clash becomes `DuplicateKey`, a deadlock or a serialization failure becomes `TransientStoreError('conflict')`, and a lost connection, a timeout, or a busy pool becomes `TransientStoreError('unavailable')`. A use case retries a conflict up to three times. The consumer leaves any `TransientStoreError` on its topic. The list of Prisma and Postgres codes lives in one file, `src/infrastructure/persistence/prisma-errors.ts`.

The inbox row keeps the payload and the error text. Postgres cannot store the character U+0000 in either, so we drop it first. A sequence past 64 bits is not written to the inbox. The row keeps the event id and the reason.

We do not publish business events, so there is no outbox. Saved HTTP responses and inbox rows stay forever in this build. Deleting them would make an old retry look like a new request.

On a laptop the Kafka producer uses the library default, and the topic has one replica. "The broker accepted it" means that one disk has it.

## What you can look at when it breaks

| You look at | You learn |
|---|---|
| The request log | One HTTP call. The token is redacted. The id matches `X-Request-Id` |
| The error body | The same request id, in problem+json |
| A ledger row's `correlationId` | The HTTP request id, or the treasury event id |
| `capacity_reservations_total` | A reserve that was saved, a refusal for capacity, or another refusal. Replaying a saved reserve does not add to the counter |
| `capacity_reserve_duration_seconds` | How long reserve took, including refusals |
| `capacity_treasury_messages_total` | Applied, ignored as stale, or dead-lettered, per topic |
| `/health/ready` | Database is up, and the consumer has joined when Kafka is on |

A normal refusal is an info log. A reserved total that would go below zero is an error log, and the transaction rolls back. Treasury logs name the event, the program, the sequence, the topic, and the outcome. A huge snapshot logs how many reservations it had, not the whole list.

We do not have distributed traces, and nothing pages you when the dead-letter topic grows. The counter for dead-lettered messages is there. Wiring an alert, and adding traces that follow an event id, is the next operational step. The ledger is still the place that explains a balance.

## Login and errors

Tokens are HS256. The issuer is `capacity-service`, the audience is `capacity-api`, and the secret is at least 32 characters. Any token with that signature is accepted. The dev-token script mints `dev-user` for 12 hours, and only when dev tokens are turned on. That flag does not change what the API accepts. The same token opens `/health/ready` and `/metrics`. Only `/health/live`, and Swagger outside production, answer without one.

Business errors use problem+json and a stable code such as `INSUFFICIENT_CAPACITY`. The domain raises a `CapacityError` with a code and a sentence, and no HTTP status. The HTTP layer owns one table that turns each code into a status: `VALIDATION_ERROR` is 400, `NOT_FOUND` is 404, `FX_RATE_UNAVAILABLE` is 422, `INTERNAL` is 500, and the other refusals are 409. A 500 does not leak the exception text. A bad treasury payload is not an HTTP error. The consumer treats it as poison.
