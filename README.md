# capacity-service

This service answers one question: how much of a financing program is still free?

An approved invoice takes a slice of the program's credit limit. Repayment puts that slice back. Treasury can change the limit, or send a full list of the invoices it believes are still outstanding. If we reserved or released something after that list was taken, we keep what we did.

Money is stored as whole minor units and sent as strings. Ten thousand euro cents (`10000` EUR) reserve `10855` USD cents at the rate shipped with this repo.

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
curl -s localhost:3000/health/ready
export TOKEN="$(npm run --silent dev-token)"
```

Ready looks like `{"status":"ok","checks":{"database":"up","kafka":"up"}}`. Live and metrics need no token. Every `/v1` route does.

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

Publishing either sample a second time changes nothing.

## How a reserve stays correct

One program is one database lock. The reserve, the ledger row, and the saved HTTP response commit together.

A success is what we save. Replaying it returns that body, including the availability from that moment. A refusal, including not enough capacity, is not saved, so the same key can succeed once the balance allows it.

A snapshot is treasury's list of what was outstanding at `asOf`. Treasury has to have ingested everything up to that moment. Anything we reserved or released after that time stays as we left it. A later snapshot cannot move `asOf` backwards.

A cross-currency amount is converted once. The stored rate is the price of one major unit, and the decimal places of the two currencies are applied before we round up. Release gives back the stored program amount. It does not ask for a new rate. `10000` EUR in, `10855` USD reserved, `10855` USD back. `1000000` JPY in, `670000` USD reserved.

A treasury message that cannot be applied is copied to the dead-letter topic, and only then marked failed. If that copy lands and the failure row does not, Kafka delivers the message again, so the dead-letter topic can hold two copies. If the database or that topic is briefly down, the message stays where it was. Saved responses and inbox rows are kept, so a replay later still means the same thing.

## Routes

| What | Method and path |
|---|---|
| Create a program | `POST /v1/programs` |
| Read it | `GET /v1/programs/:programId` |
| Availability | `GET /v1/programs/:programId/availability` |
| Price an invoice, no reserve | `POST /v1/programs/:programId/quote` |
| Reserve | `POST /v1/programs/:programId/reservations` |
| List reservations | `GET /v1/programs/:programId/reservations` |
| One reservation | `GET /v1/reservations/:reservationId` |
| Release | `POST /v1/reservations/:reservationId/release` |
| Ledger, newest first | `GET /v1/programs/:programId/ledger` |
| Process up | `GET /health/live` |
| Database and Kafka | `GET /health/ready` |
| Prometheus | `GET /metrics` |

Reserve and release require `Idempotency-Key`. List endpoints take `limit` (default 50, max 100) and an opaque `cursor`.

## Left out on purpose

- The invoice approval flow, suppliers, and the payment itself. Callers tell us when to reserve and when to release.
- Releasing part of an invoice. A later financing of the same invoice is a new id.
- gRPC, GraphQL, and Redis.
- A real identity provider, Kubernetes, and a treasury service. The script in `scripts/publish-treasury.ts` publishes the files in `samples/`.

## How it is built

The longer notes are in [docs/arc42](docs/arc42/README.md). They are written in the same plain style as this page. If you only open four of them, open "what this is for", "who talks to it", "what actually happens", and "why Prisma".

## Tests

```bash
npm test
npm run test:e2e
```

Unit tests need no Docker. The end-to-end tests use Postgres from Compose, leave Kafka off, and wipe programs, reservations, ledger rows, saved responses, and inbox messages. Run them before the walkthrough, or the program you just created will disappear.
