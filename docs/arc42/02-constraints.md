# 2. Rules we had to live with

The stack is NestJS 11, TypeScript, PostgreSQL 16, and Kafka. Amounts are whole minor units. Callers send them as strings, so a JSON number like `10000` is rejected.

One program is one database lock. HTTP and Kafka both go through the same account service, so there is only one place that changes a balance.

Health and metrics are open. Every business route needs a bearer token. That token is a local stand-in for the company login. Any valid token can create a program and release any reservation. We do not check who owns which program.

Treasury lives somewhere else. We only publish messages that we could not apply, onto a dead-letter topic.

The local demo has to go from Docker through a reserve, a release, a limit change, and a snapshot, and the numbers have to match the rate shipped in the seed.
