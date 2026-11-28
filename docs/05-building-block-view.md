# 5. The code, by layer

The code has four layers. Each one may use the layers inside it, never the ones outside. The two inner layers, domain and application, hold every rule about money and use no framework, no database driver, and no Kafka client. `npm run lint` fails if someone breaks that.

```mermaid
flowchart TB
  subgraph interfaces [interfaces: who calls us]
    http[HTTP controllers, auth, problem+json]
    messaging[Kafka consumer and treasury handler]
    ops[health and metrics]
  end
  subgraph infrastructure [infrastructure: what we call]
    store[PrismaAccountStore, all SQL]
    fxrates[PrismaFxRates]
    dlq[KafkaDlqPublisher]
    prom[PromMetrics]
  end
  subgraph application [application: use cases and ports]
    usecases[ReserveInvoice, ReleaseReservation, QuoteInvoice, OpenProgram, ProgramQueries, ApplyLimitUpdate, ApplySnapshot, TreasuryInbox]
    ports[ports: AccountStore, FxRateSource, DlqPublisher, CapacityMetrics, Clock]
  end
  subgraph domain [domain: the rules]
    money[money and FX]
    program[program balance and limits]
    reconciliation[snapshot rules and plan]
  end
  bootstrap[bootstrap: Nest modules wire ports to adapters]

  http --> usecases
  messaging --> usecases
  ops --> ports
  usecases --> ports
  usecases --> domain
  store -. implements .-> ports
  fxrates -. implements .-> ports
  dlq -. implements .-> ports
  prom -. implements .-> ports
  bootstrap --> interfaces
  bootstrap --> infrastructure
```

HTTP and Kafka call the same use cases, so there is one place that changes a balance. A use case reaches the database only through the `AccountStore` port. The Prisma adapter behind it holds every SQL statement, including the row lock.

## Folders

| Folder | What you open it for |
|---|---|
| `src/domain/money` | Parsing amounts, rounding a conversion up, the implied rate of two amounts, currencies |
| `src/domain/program` | Availability, whether a reserve fits, when a limit update applies |
| `src/domain/reconciliation` | What a snapshot changes (`reconcile.ts`), and the full write plan for it (`snapshot-plan.ts`) |
| `src/domain/errors.ts` | Business refusals with a stable code, and the treasury "poison" error |
| `src/domain/records.ts` | The shapes we store: program, reservation, ledger entry |
| `src/application/capacity` | Reserve, release, quote, open a program, and the reads |
| `src/application/treasury` | Apply a limit update, apply a snapshot, record a failed message |
| `src/application/ports` | The interfaces a use case needs from the outside |
| `src/application/retry.ts` | Which failures a use case retries, and the treasury retry |
| `src/application/views.ts` | The answers the API sends, and the bodies an idempotent replay returns |
| `src/infrastructure/persistence` | `PrismaAccountStore`, the Prisma error mapping, dropping U+0000 before Postgres sees it |
| `src/infrastructure/fx` | The seeded rates and the adapter that reads them |
| `src/infrastructure/kafka` | The dead-letter producer. It connects again on demand |
| `src/infrastructure/observability` | The three Prometheus metrics |
| `src/interfaces/http` | Controllers, request validation, auth, the problem+json filter |
| `src/interfaces/messaging` | The Kafka consumer loop, message schemas, which errors are poison and which are retried |
| `src/interfaces/ops` | `/health/live`, `/health/ready`, `/metrics` |
| `src/bootstrap` | The Nest modules. The only place that knows which adapter fills which port |
| `src/config` | Environment variables, read by the outer layers only |

## Ports and the adapters behind them

| Port | Adapter | What it hides |
|---|---|---|
| `AccountStore` | `PrismaAccountStore` | Transactions, the `FOR UPDATE` lock, batched snapshot writes, cursor queries |
| `FxRateSource` | `PrismaFxRates` | Where rates come from. A live feed would be a new adapter |
| `DlqPublisher` | `KafkaDlqPublisher` | The Kafka producer and its reconnect |
| `CapacityMetrics`, `MetricsExporter` | `PromMetrics` | prom-client |
| `Clock` | `() => new Date()` | The time. Tests pass a fixed one |

The adapter also translates its own errors. A unique-key clash becomes `DuplicateKey`. A deadlock becomes `TransientStoreError('conflict')`, which a use case retries at once. A lost connection or a busy pool becomes `TransientStoreError('unavailable')`, which leaves a Kafka message on its topic.

## Where new code goes

- A new rule about money or limits goes in `domain`. It must not need a database to run, so it gets a unit test with no setup.
- A new thing the service does goes in `application` as a use case. If it needs something from outside, add a port there and an adapter in `infrastructure`.
- A new route or a new topic goes in `interfaces`. It validates the input and calls a use case. It never calls an adapter.
- Wiring goes in `bootstrap`.

Two choices differ from the textbook. The Kafka consumer lives in `interfaces`, because it is how treasury calls us, just as a controller is how a client calls us. The environment lives in `src/config`, outside the layers, because only the outer layers read it.
