# capacity-service

This service answers one question: how much of a financing program is still free?

An approved invoice takes a slice of the program's credit limit. Repayment puts that slice back. Treasury can change the limit, or send a full list of the invoices it believes are still outstanding. If we reserved or released something after that list was taken, we keep what we did.

Money is stored as whole minor units and sent as strings. Ten thousand euro cents (`10000` EUR) reserve `10855` USD cents at the rate shipped with this repo.

## The task

> **Program Capacity & Invoice Reservation**
>
> A financing program has a total credit limit (e.g. $10,000,000). When an invoice is approved for early payment, it reserves a portion of that capacity. When repaid, the amount is released back. Your task is to implement a module that tracks this in real time — accepting reservations, processing releases, and exposing current availability to clients.
>
> Capacity data also flows in from an external treasury system via Kafka, including periodic bulk reconciliation messages that bring a program's full state up to date. Programs and invoices may be denominated in different currencies.
>
> All endpoints must be authenticated. The service should be runnable locally. Treat this as production code — if you make assumptions or trade-offs, document them briefly.

## Run it

Node 22 and Docker.

```bash
docker compose up -d
cp .env.example .env
npm ci
npx prisma migrate deploy
npx prisma db seed
npm run start:dev
```

| | |
|---|---|
| API | http://localhost:3000 |
| Docs | http://localhost:3000/docs |
| Postgres | `localhost:5432`, user `capacity`, password `capacity`, database `capacity` |
| Kafka | `localhost:9092` |

Open a second terminal and stay in it for the rest of the walkthrough.

```bash
export TOKEN="$(npm run --silent dev-token)"
curl -s localhost:3000/health/ready -H "Authorization: Bearer $TOKEN"
```

Ready looks like `{"status":"ok","checks":{"database":"up","kafka":"up"}}`. Every route needs the token, including readiness and metrics, except two. `/health/live` stays open, so a liveness probe can reach it. It says only that the process answers. Swagger at `/docs` stays open on your laptop, because a browser cannot send a token to open the page. It is turned off in production. See [what is still rough](docs/11-risks-and-technical-debt.md).

The token is a local stand-in for the company login. It lasts 12 hours and the subject is `dev-user`. Any valid token can create a program and release any reservation. This service does not check who owns which program.

## Try it

**1. Open a program.** The limit is `1000000000` minor units, which is 10,000,000.00 USD.

```bash
PROGRAM=$(curl -s -X POST localhost:3000/v1/programs \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"EU Supply Chain 2026","currency":"USD","creditLimitMinor":"1000000000"}')
PROGRAM_ID=$(node -e "console.log(JSON.parse(process.argv[1]).id)" "$PROGRAM")
echo "$PROGRAM_ID"
```

**2. Ask what 100.00 EUR would cost, without reserving it.**

```bash
curl -s -X POST "localhost:3000/v1/programs/$PROGRAM_ID/quote" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"sourceAmountMinor":"10000","sourceCurrency":"EUR"}'
```

You should see `programAmountMinor` `"10855"`, `fxRate` `"1.085500000000"`, and `sufficient` `true`. Availability is still `1000000000`.

**3. Reserve that invoice.** The key must be 8 to 200 characters. Sending the same key and the same body again returns the same reservation and does not reserve twice.

```bash
RESERVE=$(curl -s -X POST "localhost:3000/v1/programs/$PROGRAM_ID/reservations" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: demo-reserve-01" \
  -d '{"externalInvoiceId":"INV-2026-0001","sourceAmountMinor":"10000","sourceCurrency":"EUR"}')
echo "$RESERVE"
RESERVATION_ID=$(node -e "console.log(JSON.parse(process.argv[1]).id)" "$RESERVE")
```

`programAmountMinor` is `"10855"`. `availableMinor` is `"999989145"`.

**4. Release it.** A second release, with a new key, is a success and does not add the money back again.

```bash
curl -s -X POST "localhost:3000/v1/reservations/$RESERVATION_ID/release" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: demo-release-01" \
  -d '{}'

curl -s "localhost:3000/v1/programs/$PROGRAM_ID/availability" \
  -H "Authorization: Bearer $TOKEN"
```

Availability is back to `"1000000000"`.

**5. Read the ledger.** Newest row first: a `RELEASE` of `-10855`, then the `RESERVE` of `10855`, then the `LIMIT_SET` from when the program was created.

```bash
curl -s "localhost:3000/v1/programs/$PROGRAM_ID/ledger" \
  -H "Authorization: Bearer $TOKEN"
```

**6. Let treasury raise the limit.** The API process has to be the one you started above, so it is listening on Kafka. The publisher prints a KafkaJS warning. Ignore it. The message still arrives.

```bash
npx tsx scripts/publish-treasury.ts treasury.capacity.updates \
  ./samples/limit-update.json --program-id "$PROGRAM_ID"

curl -s "localhost:3000/v1/programs/$PROGRAM_ID/availability" \
  -H "Authorization: Bearer $TOKEN"
```

`creditLimitMinor` and `availableMinor` are both `"1200000000"`.

**7. Send a snapshot of outstanding invoices.** This sample says the limit sequence is `1`, which step 6 already applied, so the limit stays `1200000000`. It also says invoice `INV-1` is outstanding for `25000000`. Your EUR invoice was reserved and released after the snapshot's `asOf` (`2026-11-26T10:00:00.000Z`), so it stays released.

```bash
npx tsx scripts/publish-treasury.ts treasury.capacity.reconciliations \
  ./samples/reconciliation.json --program-id "$PROGRAM_ID"

curl -s "localhost:3000/v1/programs/$PROGRAM_ID/availability" \
  -H "Authorization: Bearer $TOKEN"
```

`reservedMinor` is `"25000000"`. `availableMinor` is `"1175000000"`. The reservation list shows `INV-1` with `origin` `"TREASURY"`.

The script gives each publish a new event id, so the same files work for a second program. Publishing either sample again for this program changes nothing, because that sequence is already stored.

## How a reserve stays correct

One program is one database lock. The reserve, the ledger row, and the saved HTTP response commit together.

A success is what we save. Replaying it returns that body, including the availability from that moment, even if the FX rate or the program has changed since. A refusal, including not enough capacity, is not saved, so the same key can succeed once the balance allows it. The amount is compared after parsing, so `"010000"` and `"10000"` are the same request.

A snapshot is treasury's list of what was outstanding at `asOf`. Treasury has to have ingested everything up to that moment. Anything we reserved or released after that time stays as we left it. A later snapshot cannot move `asOf` backwards.

A cross-currency amount is converted once. The stored rate is the price of one major unit, and the decimal places of the two currencies are applied before we round up. Release gives back the stored program amount. It does not ask for a new rate. `10000` EUR in, `10855` USD reserved, `10855` USD back. `1000000` JPY in, `670000` USD reserved.

A treasury message that cannot be applied is copied to the dead-letter topic, and only then marked failed. If that copy lands and the failure row does not, Kafka delivers the message again, so the dead-letter topic can hold two copies. If the database or that topic is briefly down, the message stays where it was. That includes a lost connection, a timeout, and a connection pool that is busy for a moment. If Kafka was down when the process started, the dead-letter producer connects on the next message that needs it. Saved responses and inbox rows are kept, so a replay later still means the same thing.

A snapshot writes its changes in batches of 1000 rows, so the largest one allowed, 5000 invoices, applies in well under a second on a laptop.

## Routes

| What | Method and path |
|---|---|
| Create a program | `POST /v1/programs` |
| List every program, newest first | `GET /v1/programs` |
| Read it | `GET /v1/programs/:programId` |
| Availability | `GET /v1/programs/:programId/availability` |
| Price an invoice, no reserve | `POST /v1/programs/:programId/quote` |
| Reserve | `POST /v1/programs/:programId/reservations` |
| List reservations | `GET /v1/programs/:programId/reservations` |
| One reservation | `GET /v1/reservations/:reservationId` |
| Release | `POST /v1/reservations/:reservationId/release` |
| Ledger, newest first | `GET /v1/programs/:programId/ledger` |
| Process up, no token | `GET /health/live` |
| Database and Kafka | `GET /health/ready` |
| Prometheus | `GET /metrics` |

Reserve and release require `Idempotency-Key`. List endpoints take `limit` (default 50, max 100) and an opaque `cursor`.

## Code layout

Four layers. Each one may use the layers below it in this list, never the ones above.

```
src/
  interfaces/      who calls us: HTTP controllers, auth, the Kafka consumer, health and metrics
  infrastructure/  what we call: Postgres through Prisma, the dead-letter producer, Prometheus
  application/     the use cases (reserve, release, apply a snapshot) and the ports they need
  domain/          the rules: money and FX, program limits, what a snapshot changes
  bootstrap/       the Nest modules that fill each port with its adapter
  config/          environment variables
```

The domain and the application import no framework, no database driver, and no Kafka client. `npm run lint` fails if they do. [The code, by layer](docs/05-building-block-view.md) has the full map and says where new code goes.

## Assumptions and trade-offs

- **Auth.** Every route needs a bearer token, `/health/ready` and `/metrics` included. Two routes are exceptions. `/health/live` stays open for the liveness probe, and it carries no data. Swagger (`/docs`, `/docs-json`) runs only outside production, as a developer tool. Any valid token may touch any program, because there is no real login system here.
- **Currencies.** Five are known: USD, EUR, GBP, JPY, and KWD. The rates are static and come from the seed: EUR, GBP, and JPY to USD, and their inverses. There is no cross rate through USD, so a GBP invoice on an EUR program is refused with `FX_RATE_UNAVAILABLE`.
- **Rounding.** A conversion rounds up, so a program never holds less than the invoice is worth.
- **Treasury is the source of truth for the past.** A snapshot owns everything up to `asOf`. We keep what we did strictly after it. Treasury must set `asOf` only after it has ingested everything up to that moment.
- **Programs come only from our API.** Treasury updates programs we already hold. A limit update or a snapshot for an id we do not know goes to the dead-letter topic with `PROGRAM_NOT_FOUND`, so a wrong id is seen instead of turning into a new program. Treasury has to use the id that `POST /v1/programs` returned.
- **Treasury rates.** When treasury sets a reservation's amount, the stored rate becomes the ratio of the program amount to the source amount, dated `asOf`. It explains the row. It is not a market rate.
- **Poison or retry.** A message whose content cannot work goes to the dead-letter topic. An error the database or broker raises for a moment leaves it on the topic. An error we do not recognise is treated as poison, so one bad message cannot block a partition.
- **Stored text.** Postgres cannot store the character U+0000. It is dropped from a treasury payload before the inbox row is written.
- **One invoice, one life.** Release frees the whole amount. A released invoice id cannot be reserved again through the API. A snapshot can reopen it.

[The longer notes](docs/README.md) follow arc42 and explain each of these.

## Left out on purpose

- The invoice approval flow, suppliers, and the payment itself. Callers tell us when to reserve and when to release.
- Releasing part of an invoice. A later financing of the same invoice is a new id.
- gRPC, GraphQL, and Redis.
- A real identity provider, Kubernetes, and a treasury service. The script in `scripts/publish-treasury.ts` publishes the files in `samples/`.

What is still missing before production, in the order to do it, is the checklist in [Before production](docs/11-risks-and-technical-debt.md#before-production).

## Tests

```bash
npm test
npm run test:e2e
```

Unit tests need no Docker. The end-to-end tests use Postgres from Compose, leave Kafka off, and wipe programs, reservations, ledger rows, saved responses, and inbox messages. Run them before the walkthrough, or the program you just created will disappear.
