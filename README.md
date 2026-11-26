# capacity-service

Real-time capacity for early-payment financing programs. An approved invoice reserves part of a program's credit limit, and repayment releases that amount. Treasury updates the limit and sends full reservation snapshots over Kafka. The service keeps local reserves that happened after a snapshot's `asOf` and lets treasury own everything up to that instant. Programs and invoices may use different currencies.

## Run locally

Node.js 22 and Docker.

```bash
docker compose up -d
cp .env.example .env
npm ci
npx prisma migrate deploy
npx prisma db seed
npm run start:dev
```

Postgres is `capacity` / `capacity` on `localhost:5432`. Kafka is `localhost:9092`. The API listens on port 3000. `GET /health/live` and `GET /health/ready` need no token. When `KAFKA_ENABLED=true`, readiness also requires the consumer to have joined the group.

Mint a local token (HS256, 12 hours, `sub` `dev-user`):

```bash
export TOKEN="$(npm run --silent dev-token)"
```

## Demo script

Create a USD program with a limit of `1000000000` minor units. Reserve `10000` EUR. The seeded EUR/USD rate is `1.085500000000`, so the program amount is `10855` and availability falls to `999989145`. Release restores `1000000000`.

```bash
PROGRAM=$(curl -s -X POST localhost:3000/v1/programs \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"EU Supply Chain 2026","currency":"USD","creditLimitMinor":"1000000000"}')

PROGRAM_ID=$(node -e "console.log(JSON.parse(process.argv[1]).id)" "$PROGRAM")

RESERVE=$(curl -s -X POST "localhost:3000/v1/programs/$PROGRAM_ID/reservations" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: $(uuidgen)" \
  -d '{"externalInvoiceId":"INV-2026-0001","sourceAmountMinor":"10000","sourceCurrency":"EUR"}')

node -e "const b=JSON.parse(process.argv[1]); console.log(b.programAmountMinor, b.availableMinor)" "$RESERVE"

curl -s "localhost:3000/v1/programs/$PROGRAM_ID/availability" \
  -H "Authorization: Bearer $TOKEN"

RESERVATION_ID=$(node -e "console.log(JSON.parse(process.argv[1]).id)" "$RESERVE")

curl -s -X POST "localhost:3000/v1/reservations/$RESERVATION_ID/release" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: $(uuidgen)" \
  -d '{}'

curl -s "localhost:3000/v1/programs/$PROGRAM_ID/availability" \
  -H "Authorization: Bearer $TOKEN"
```

Expected reserve body: `programAmountMinor` `"10855"`, `availableMinor` `"999989145"`. After release, `availableMinor` is `"1000000000"`.

The ledger for that flow is newest first: `RELEASE` of `-10855`, then `RESERVE` of `10855`, then the opening `LIMIT_SET`.

```bash
curl -s "localhost:3000/v1/programs/$PROGRAM_ID/ledger" \
  -H "Authorization: Bearer $TOKEN"
```

Publish the sample limit update, then the sample snapshot. The API must be running so the consumer can apply them. The update sets the limit to `1200000000` (`availableMinor` `1200000000` while nothing is reserved). The snapshot's `limitSequence` is `1`, the same value the update just stored, so the limit stays `1200000000`. It inserts treasury reservation `INV-1` for `25000000`. Availability becomes `1175000000`.

```bash
npx tsx scripts/publish-treasury.ts treasury.capacity.updates \
  ./samples/limit-update.json --program-id "$PROGRAM_ID"

npx tsx scripts/publish-treasury.ts treasury.capacity.reconciliations \
  ./samples/reconciliation.json --program-id "$PROGRAM_ID"

curl -s "localhost:3000/v1/programs/$PROGRAM_ID/availability" \
  -H "Authorization: Bearer $TOKEN"
```

`samples/reconciliation.json` has `asOf` `2026-11-26T10:00:00.000Z`. The EUR reserve from this script is after that cut, so the snapshot leaves it released and adds `INV-1`.

## API

Bearer auth on every `/v1` route. Interactive docs are at `/docs` when `NODE_ENV` is not `production`.

| Method | Path | Success | Notes |
|---|---|---|---|
| `POST` | `/v1/programs` | 201 | Create a program |
| `GET` | `/v1/programs/:programId` | 200 | |
| `GET` | `/v1/programs/:programId/availability` | 200 | |
| `POST` | `/v1/programs/:programId/quote` | 200 | Indicative FX preview |
| `POST` | `/v1/programs/:programId/reservations` | 201 | Requires `Idempotency-Key` |
| `GET` | `/v1/programs/:programId/reservations` | 200 | `status`, `limit`, `cursor` |
| `GET` | `/v1/reservations/:reservationId` | 200 | |
| `POST` | `/v1/reservations/:reservationId/release` | 200 | Requires `Idempotency-Key` |
| `GET` | `/v1/programs/:programId/ledger` | 200 | Newest first. `limit`, `cursor` |
| `GET` | `/health/live` | 200 | No auth |
| `GET` | `/health/ready` | 200 or 503 | No auth |
| `GET` | `/metrics` | 200 | No auth |

`Idempotency-Key` is 8 to 200 characters, scoped by actor, method, and path. Amounts are decimal strings. List `limit` defaults to 50 and maxes at 100. The cursor is an opaque base64url of `{ "createdAt", "id" }`.

## Consistency

Each mutation locks the program row with `SELECT … FOR UPDATE`, then writes the reservation, the ledger row, and the idempotency record in that transaction. `programs.reserved_minor` is updated from the locked value plus the delta.

A snapshot is the full outstanding set as of `asOf`. Rows reserved or released strictly after `asOf` stay as the API left them. Treasury owns the past.

## Money

Balances are integer minor units. The API sends and returns them as strings. Cross-currency conversion uses the stored rational and rounds by ceiling, so the program is never under-reserved. Release subtracts the stored program amount and does not request a new rate. `10000` EUR at the seed rate is `10855` USD, and releasing it restores exactly `10855`.

## Assumptions

- Treasury sends one sequence space per program on each topic. The two topics are independent.
- Snapshot reservation amounts are in the program currency.
- Clocks are close enough that `reservedAt > asOf` means "not in this snapshot". There is no skew margin.
- One reservation lifecycle per `(program, externalInvoiceId)`. A released invoice cannot be reserved again under that id.
- Full release only.
- Program creation is not idempotent.
- An idempotent replay returns the original success body, including that moment's `availableMinor`.
- An empty reconciliation `reservations` array means nothing was outstanding.
- Snapshot `asOf` is monotonic with `snapshot_sequence`. Overlay uses `asOf`, not `occurredAt`.
- Treasury message sequences start at 1.
- Health and metrics are unauthenticated. Business routes are not.
- The dev JWT is an HS256 stand-in for the platform identity provider.
- A poison treasury message is quarantined. A later snapshot heals state. DLQ depth is the alert.
- `reserved_minor` may exceed `credit_limit_minor` after a limit cut. New reserves then fail. Existing ones are not force-released.

## Out of scope

- Invoice approval, supplier onboarding, payments, and the repayment ledger. This service stores the reservation.
- Partial release. A later financing of the same commercial invoice is a new `externalInvoiceId`.
- gRPC and GraphQL.
- Redis. Idempotency and availability commit with the balance in Postgres.
- Outbound Kafka, CQRS read models, and a saga engine.
- Kubernetes, Terraform, an API gateway, and a real identity provider.
- A treasury producer. `scripts/publish-treasury.ts` publishes the samples.

## Tests

Unit tests need no Docker:

```bash
npm test
```

End-to-end tests use the Postgres from Compose. They disable Kafka and call the handler directly. `npm run test:e2e` truncates programs, reservations, ledger rows, idempotency records, and inbox messages.

```bash
npm run test:e2e
```
