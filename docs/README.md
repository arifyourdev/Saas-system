# Architecture documentation

| Milestone | Status |
|---|---|
| 1. Requirements and architecture | Approved 2026-12-27, with the defaults for decisions D1 to D4 |
| 2. Database | Approved 2026-12-27: [design](database/README.md), [table reference](database/tables.md) |
| 3. Backend structure | Approved 2026-12-27: [guide](backend/README.md) |
| 4. Authentication and access | Approved 2026-12-27: [guide](identity-access/README.md) |
| 5. Multi-tenant architecture | Approved 2026-12-27: [guide](tenancy/README.md) |
| 6. Organizations, members and teams | Approved 2026-12-27: [guide](membership/README.md) |
| 7. Projects, tasks and files | Approved 2026-12-27: [guide](projects/README.md) |
| 8. Live updates, notifications and audit log | Approved 2026-12-28: [guide](realtime/README.md) |
| 9. Subscriptions and billing | Approved 2026-12-28: [guide](billing/README.md) |
| 11. Web app, before Milestone 10 | Approved 2026-12-28: [guide](web/README.md) |
| 10. AI assistant | Approved 2026-12-28: [guide](ai/README.md) |
| 12. Testing and performance | Approved 2027-01-01: [testing](testing/README.md), [performance](performance/README.md) |
| 13. Docker, CI and CD | [Guide](delivery/README.md), waiting for approval |

## Read in this order

| # | Document | What it settles |
|---|---|---|
| 1 | [Requirements](architecture/01-requirements.md) | Scope, assumptions, missing decisions, conflicts in the brief, targets |
| 2 | [System architecture](architecture/02-system-architecture.md) | Containers, modules, request path, tenancy, events, real-time, failure handling |
| 3 | [AI architecture](architecture/03-ai-architecture.md) | Agent loop, tool permissions, approvals, RAG, cost control |
| 4 | [Security and threat model](architecture/04-security.md) | Trust boundaries, threats, controls, how each is tested |
| 5 | [Capacity and cost](architecture/05-capacity-and-cost.md) | Load arithmetic, sizing, bottlenecks, benchmark plan, running cost |
| 6 | [Delivery plan](architecture/06-delivery-plan.md) | Repository layout, milestone order, Milestone 1 checklist |

## Architecture decision records

| ADR | Decision |
|---|---|
| [0001](adr/0001-modular-monolith.md) | Modular monolith, one image with three process types |
| [0002](adr/0002-tenancy-shared-schema-rls.md) | Shared schema with row-level security |
| [0003](adr/0003-pgbouncer.md) | PgBouncer rather than RDS Proxy |
| [0004](adr/0004-postgres-only-defer-mongodb.md) | PostgreSQL for all durable data; MongoDB deferred |
| [0005](adr/0005-sql-first-kysely.md) | SQL-first migrations with Kysely, not an ORM |
| [0006](adr/0006-outbox-bullmq.md) | Transactional outbox, BullMQ, two Redis instances |
| [0007](adr/0007-realtime.md) | Socket.IO carrying change hints, not state |
| [0008](adr/0008-sessions-and-tokens.md) | Short access tokens, rotating refresh tokens, server-side sessions |
| [0009](adr/0009-authorization.md) | Scoped RBAC with permissions as code |
| [0010](adr/0010-ai-service.md) | Separate AI service that owns its agent loop |
| [0011](adr/0011-vector-search.md) | Vectors in PostgreSQL, with exact search |
| [0012](adr/0012-aws-runtime-and-edge.md) | ECS Fargate behind CloudFront and an ALB; where Nginx fits |
| [0013](adr/0013-frontend.md) | Next.js, TanStack Query for server state, Zustand for UI state |
| [0014](adr/0014-http-layer.md) | Fastify, with one Zod schema for each request and response |
| [0015](adr/0015-idempotent-requests.md) | Retry keys saved in the same transaction as the change |
| [0016](adr/0016-plan-limits-and-quotas.md) | Plan limits in PostgreSQL, request quotas in Redis |
| [0017](adr/0017-file-storage-and-scanning.md) | Files go straight to S3 and are scanned before anyone can download them |
| [0018](adr/0018-payments-stripe-authoritative.md) | Stripe decides who pays, and we copy its state |
| [0019](adr/0019-browser-talks-to-the-api.md) | The browser talks to the API, and the web server holds no session |
| [0020](adr/0020-core-starts-runs-and-makes-changes.md) | The core starts every AI run and makes every change |
| [0021](adr/0021-openai.md) | OpenAI for the model and the vectors |
| [0022](adr/0022-statements-under-load.md) | Kept query plans, and transactions that start together with their first query |
| [0023](adr/0023-overload.md) | A server refuses what is too much, instead of letting everybody wait |
| [0024](adr/0024-releases.md) | One signed release for every environment, and two colours on a server |

## Evidence

[Spike 001](architecture/spikes/001-rls-pooling/README.md) tests the tenant isolation design on
PostgreSQL 18 behind PgBouncer. Its results shaped ADRs 0002 and 0003.
