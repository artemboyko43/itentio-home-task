# capacity-service

capacity-service tracks financing-program credit capacity in real time. An approved invoice reserves part of the program limit, and repayment releases it. Treasury can update limits and send full reconciliation snapshots over Kafka. Programs and invoices may use different currencies.

## Prerequisites

- Node.js 22
- Docker

## Status

Implementation in progress.

```bash
docker compose up -d
cp .env.example .env
npm ci
npm run start:dev
```

`GET /health/live` and `GET /health/ready` report process and database status.
