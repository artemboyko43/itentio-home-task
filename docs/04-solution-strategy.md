# 4. The idea in one page

The balance lives in Postgres. `reserved_minor` on the program is a running total of the active reservations. We update it in the same transaction as the reservation and the ledger row. If that transaction rolls back, all three roll back.

The ledger is append-only. You can read it. You cannot edit or delete a row. Each insert takes its own clock time, so rows in one transaction can differ by a few milliseconds, and two timestamps can also collide. `seq` is the order. Higher means newer.

Kafka is a feed of instructions, not a second copy of the balance. We apply a limit change or a snapshot only when its sequence is newer than the one we already stored. The "we applied this event" row is written in the same database transaction as the balance change.

If Postgres or the broker blinks, we leave the Kafka message where it is and let Kafka send it again. If the message itself is nonsense, we copy it to the dead-letter topic and only then mark it failed.

Currency conversion happens once, before we take the lock. The rate is the price of one major unit, scaled by the decimal places of the two currencies, then rounded up. We store the program amount. Release gives that amount back. We do not ask for a fresh rate on the way out.

The code is in four layers, and dependencies point inwards. The domain holds the rules: money, limits, and what a snapshot changes. The application holds the use cases, such as reserve, release, and apply a snapshot, and the ports they need. Neither layer imports NestJS, Prisma, Kafka, or zod, and ESLint fails the build if one does. Infrastructure implements the ports with Prisma, Kafka, and prom-client. Interfaces turn an HTTP request or a Kafka message into a use case call. [The code, by layer](05-building-block-view.md) has the map.

Prisma holds the schema and the ordinary inserts. Every SQL statement sits in one adapter, `PrismaAccountStore`. The lock is a raw `SELECT … FOR UPDATE`, because that statement should be obvious when someone reads the code. [Why Prisma](09-architecture-decisions.md) explains why we did not switch to hand-written SQL for everything.

When something breaks, you have logs, a request id, three metrics, health checks, and the ledger. We did not add distributed tracing.
