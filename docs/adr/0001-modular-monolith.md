# ADR 0001: Modular monolith with three process types

Status: accepted, 2026-12-27

## 1. Context

One small team is building about twelve related business areas. The target is 2,000 concurrent users. Boundaries between areas will shift as the product is learned.

## 2. Problem

How should the code be divided so it stays maintainable now and can be split later, without paying for distribution before it is needed?

## 3. Available alternatives

| Option | Assessment |
|---|---|
| Layered monolith, no module rules | Fastest start, but becomes tangled and costly to split |
| **Modular monolith** | One deployment and one database, with enforced boundaries |
| Microservices | Independent scaling and deployment, at the price of network failures, distributed transactions and much more operations work |
| Serverless functions | Low idle cost, but awkward for WebSockets, connection pools and long jobs |

## 4. Selected solution

A NestJS modular monolith built into one image and run as `api`, `realtime` and `worker`. The AI service is separate ([ADR 0010](0010-ai-service.md)).

## 5. Reasons for selection

Creating a task touches permissions, limits, activity and events. Here that is one database transaction; across services it would be a saga. The three processes already provide the separate scaling that is actually needed.

## 6. Advantages

- Simple transactions, debugging and local setup
- Refactoring a boundary is a code change, not a data migration
- A single pipeline

## 7. Disadvantages

- A bad release affects every module, mitigated by gradual rollout and automatic rollback
- Boundaries erode without the CI import check
- All core modules share one language and release schedule

## 8. Scalability implications

Processes are stateless and scale horizontally. The shared database is the eventual limit, well above the target load.

## 9. Security implications

Fewer network surfaces and credentials to protect. In exchange, code in any module runs with the same database role, so row-level security matters more.

## 10. Future migration strategy

Extract a module when it needs a different runtime, distorts scaling, or gains its own team. The steps: its events already leave through the outbox, replace its public interface with a network client, move its tables, then switch. Analytics is the likely first candidate.
