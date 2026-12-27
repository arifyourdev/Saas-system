# ADR 0006: Transactional outbox with BullMQ and two Redis instances

Status: accepted, 2026-12-27

## 1. Context

A task change triggers notifications, live updates, analytics, audit and AI indexing. None of these should slow down or break the edit itself.

## 2. Problem

How can events reach every consumer reliably without a heavy messaging platform?

## 3. Available alternatives

| Option | Assessment |
|---|---|
| Publish straight to a queue after commit | Loses events if the process stops in between |
| **Outbox, BullMQ and Redis** | Reliable at this scale with one familiar tool |
| Outbox with SNS and SQS | Fully managed and durable, but harder to run locally and weaker for scheduled jobs |
| Kafka | Replay and very high throughput, far beyond a peak of 60 writes a second |
| PostgreSQL as the only queue | Fewest parts, but adds load to the primary and needs custom tooling |

## 4. Selected solution

Events are stored in an outbox table in the same transaction as the change. A relay copies them to one BullMQ queue per consumer. Queues and cache use separate Redis instances.

## 5. Reasons for selection

The outbox makes PostgreSQL the record of what happened, so Redis may lose data without losing events. BullMQ adds delays, retries, schedules and concurrency limits.

## 6. Advantages

- No lost events, and safe replay
- Consumers fail independently
- Works fully on a laptop

## 7. Disadvantages

- At-least-once delivery, so every consumer must be idempotent
- Adds up to about a second of delay
- The outbox needs regular pruning

## 8. Scalability implications

Workers scale with queue age. The relay can run several copies because it claims rows with `SKIP LOCKED`. The practical limit is outbox write volume, thousands of events per second.

## 9. Security implications

Jobs carry IDs and `org_id`, not content or secrets. Workers open a tenant transaction like any request.

## 10. Future migration strategy

Consumers depend on an event contract, not BullMQ. Replace the relay's target with SQS or Kafka when outside systems need the stream or volume grows about a hundredfold.

Queues need `noeviction` and caches need eviction, hence two instances. BullMQ's documentation rules out ElastiCache Serverless, so nodes are used. Redis OSS 7 is the starting engine. BullMQ's compatibility page does not mention Valkey, so a switch, which AWS prices lower, waits for our own queue tests to pass on it.
