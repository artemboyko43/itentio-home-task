# 9. Choices, and why

| We chose | Instead of | Because |
|---|---|---|
| One set of use cases for HTTP and Kafka | Math in the controllers and in Kafka | Two formulas will drift |
| Four layers, with a core that has no framework, and ESLint guarding the borders | Folders by technical type, with Prisma and NestJS inside the rules | The rules can be read and tested without a database or Nest. Prisma or Kafka can change without touching a rule. A border that is only a convention erodes; a lint error does not |
| Lock the program row, and also check a version | Either one alone | The lock stops the race. The version fails closed if a future change forgets the lock |
| Read committed | A stricter isolation level | The lock is what protects the balance |
| An append-only ledger ordered by `seq` | Sorting only by time | Timestamps in one transaction can differ, and they can also collide |
| Save the HTTP response in the same transaction | A cache of idempotency keys | A replay returns the original body, including the availability from that moment |
| Convert before the lock, and store the rate | Convert again on release | Release must give back the amount we actually held |
| A separate sequence per Kafka topic | One global sequence | A snapshot and a limit change are not one stream |
| Keep local changes strictly after `asOf` | Trust the snapshot clock field `occurredAt` | Treasury owns the past. We own what happened since. A later snapshot cannot move `asOf` backwards |
| Copy poison to the dead-letter topic, then mark it failed | Mark it failed first | If the copy fails, the next delivery must still be allowed to run |
| Leave retryable failures on the topic | Dead-letter them after a few hundred milliseconds | A two-second database restart must not drop a "suspend this program" message |
| No cache in front of the balance | Redis | A cache would be a second balance |
| Write a snapshot's changes in batches of 1000 rows | One statement per row | 5000 rows one at a time took about 17 seconds, too close to the 20-second transaction timeout, and the program stays locked the whole time |
| Look for a saved response before quoting FX | Quote first, then check the key inside the lock | A replay must return what we saved, even when the rate is gone. The check inside the lock still settles two requests that arrive together |

## Why Prisma stays

Prisma is what most TypeScript product teams reach for, including fintech startups. It gives us the schema, the migrations, and ordinary inserts with types. The money path does not trust the ORM to invent the lock: that statement is raw SQL, amounts are `bigint`, and the database rejects a negative reserved total.

People who run a bank's ledger, or an exchange, usually do not put an ORM on that transaction. They write SQL by hand, or use jOOQ, from Java or C++, on PostgreSQL, Oracle, or Db2. They want every statement in the ledger path to be readable as SQL. That is a different job from this service.

If we stayed in Node and wanted the SQL more visible, the other honest options are:

| Tool | Who uses it | Would we switch? |
|---|---|---|
| Prisma | TypeScript product APIs | This is what we use |
| Drizzle | Newer TypeScript services that want SQL closer to the code | Fine, and not worth a rewrite now |
| Knex or `pg` | Teams that want every query in SQL | More boilerplate, same constraints |
| TypeORM | Older Nest apps | Weaker `bigint` and migrations |
| jOOQ or JDBC | Core banking | The usual choice in that world, in another language |

Changing the library would not make the balances righter. The lock, the integer money, the stored rate, and the append-only ledger do that.

We also refused two clever ideas. There is no Redis in front of the balance. We do not ask for a new FX rate when an invoice is repaid. A snapshot updates the rows that differ. It does not delete the set and insert it again.
