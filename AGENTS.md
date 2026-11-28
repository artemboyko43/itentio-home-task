The notes in `docs/` follow the [arc42](https://arc42.org/) standard.

## Layers

The code in `src/` has four layers. Dependencies point inwards only. ESLint enforces this, so `npm run lint` fails on a wrong import.

| Layer | Holds | May import |
|---|---|---|
| `src/domain` | Rules about money, limits, and snapshots. Plain TypeScript | Nothing outside `src/domain` |
| `src/application` | Use cases, ports (interfaces), retry rules, API views | `src/domain` |
| `src/infrastructure` | Adapters that implement ports: Prisma, Kafka producer, prom-client | `src/application`, `src/domain`, `src/config` |
| `src/interfaces` | HTTP controllers, DTOs, auth, the Kafka consumer, health and metrics | `src/application`, `src/domain`, `src/config` |
| `src/bootstrap` | Nest modules that wire ports to adapters with `useFactory` | Everything |

- Domain and application never import `@nestjs/*`, `@prisma/*`, `kafkajs`, `zod`, `class-validator`, or `prom-client`.
- A new rule goes in the domain, with a unit test that needs no database.
- A new use case goes in the application. If it needs the outside world, add a port there and an adapter in infrastructure.
- A controller or a consumer calls use cases, never an adapter.
- SQL lives only in `src/infrastructure/persistence/prisma-account-store.ts`. Prisma and Postgres error codes live only in `prisma-errors.ts` next to it.
- Use-case unit tests use `src/application/testing/in-memory-account-store.ts`. End-to-end tests in `test/` run against Postgres.
