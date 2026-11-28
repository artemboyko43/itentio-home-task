# 2. Rules we had to live with

The stack is NestJS 11, TypeScript, PostgreSQL 16, and Kafka. Amounts are whole minor units. Callers send them as strings, so a JSON number like `10000` is rejected.

One program is one database lock. HTTP and Kafka both call the same use cases, so there is only one place that changes a balance. Those use cases, and the rules under them, use no framework and no database driver.

The task says every endpoint must be authenticated. Every business route needs a bearer token, and so do `/health/ready` and `/metrics`. Prometheus and a readiness probe send the token with each request. Two exceptions are kept on purpose:
- `/health/live` answers without a token. A liveness probe has to reach the process even when login is broken, and the answer carries no data: only that the process is up.
- Swagger at `/docs` and `/docs-json` runs only outside production. A browser cannot send a bearer token to open the page. With `NODE_ENV=production` the pages do not exist.

See [what is still rough](11-risks-and-technical-debt.md).

The token is a local stand-in for the company login. Any valid token can create a program and release any reservation. We do not check who owns which program.

Treasury lives somewhere else. We only publish messages that we could not apply, onto a dead-letter topic.

The local demo has to go from Docker through a reserve, a release, a limit change, and a snapshot, and the numbers have to match the rate shipped in the seed.
