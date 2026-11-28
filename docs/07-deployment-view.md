# 7. What runs on your machine

```mermaid
flowchart LR
  subgraph host [Your machine]
    api[API on port 3000]
    subgraph compose [Docker Compose]
      pg[(Postgres on 5432)]
      kafka[Kafka on 9092]
    end
  end
  api --> pg
  api --> kafka
```

Start it with the commands in the README. Postgres is user `capacity`, password `capacity`, database `capacity`. Kafka has three topics, three partitions each, and one copy of every record.

That one copy is enough for a laptop. Restarting the API does not lose a message Kafka already stored. Losing the Docker disk does. A real deployment would back up Postgres and run Kafka with three replicas. This repo does not include that.

`GET /health/ready` checks the database. When Kafka is turned on, it also checks that the consumer has joined the group. If Kafka is down at startup, the process keeps trying and readiness stays down until the join works. The process itself stays up, so a short broker blip does not kill it. The dead-letter producer also recovers. When it could not connect at startup, it connects on the next message that has to be dead-lettered. Until then that message stays on its topic.

GitHub Actions runs the unit tests with no Docker. The end-to-end tests use Postgres and leave Kafka off.
