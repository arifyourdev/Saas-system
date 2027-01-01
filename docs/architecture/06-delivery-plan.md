# 6. Delivery plan

## 6.1 Repository layout

One repository, so an API change and its client change land together. `infra/terraform` and
`infra/observability` come with Milestone 14.

```text
saas-system/
├── apps/
│   ├── core/              NestJS: entry points api, realtime, worker
│   │   └── src/
│   │       ├── modules/   identity, organizations, access, projects, tasks, ...
│   │       │   └── tasks/ domain/ application/ infrastructure/ http/ index.ts
│   │       └── platform/  database, events, http, errors, logging, telemetry, ...
│   ├── web/               Next.js, with its browser tests in e2e/
│   └── ai/                FastAPI service and agent worker, with the AI evaluation in tests/
├── packages/
│   └── contracts/         Request and response schemas
├── db/
│   ├── bootstrap/         Roles, schemas and extensions
│   ├── migrations/        SQL, the source of truth for the schema
│   ├── seed/              Demo and large-volume data
│   ├── tests/             Isolation, rules, concurrency and query plans
│   └── tools/             Documentation and query-plan generators
├── infra/
│   ├── compose/           Local environment, tests, scans
│   ├── server/            Staging, demo or a small start on one server: Nginx, releases
│   ├── terraform/
│   └── observability/     Collector, dashboards, alerts
├── load/                  Load, stress and failure tests
├── docs/
└── .github/workflows/
```

## 6.2 Versions

Latest stable releases on 2026-12-27. Exact versions are pinned in the lockfile.

| Tool | Version | Note |
|---|---|---|
| Node.js | 26 LTS | In containers and CI. This machine has 24, supported until April 2028 |
| TypeScript | 6.0 | Version 7 is out, but the NestJS 12 CLI depends on 6.0 |
| NestJS, Next.js, React | 12, 16, 19 | |
| PostgreSQL, pgvector | 18, latest on RDS | Version 18 provides `uuidv7()` |
| Python, FastAPI | 3.14, 0.169 | In containers only: the same policy blocks some of its packages |
| BullMQ, Zod, Kysely | 6, 4, 0.29 | |
| pnpm | 11 | Version 12 is a native program that this Windows machine's Application Control policy blocks. Version 11 runs on Node.js |

The same policy blocks the `@swc/core` package, so `tsc` compiles the backend. The compiler inside Next.js is not affected. Terraform for Milestone 14 can run in a container.

## 6.3 Changes to the milestone order

The 14 milestones stand, with four adjustments. Leaving integration to the end is the main schedule risk
in the original order.

| Change | Reason |
|---|---|
| Docker Compose and CI start in Milestone 3, not 13 | Every later milestone needs a database, and tests that do not run automatically decay |
| Tests ship inside each milestone; Milestone 12 covers load, chaos and end-to-end depth | Tenant isolation must be proven as each endpoint appears |
| The web app, Milestone 11, comes before AI, Milestone 10 (decided 2026-12-28) | The API it needs is ready, and using it shows gaps before the AI builds on it. The AI screens come with Milestone 10 |
| Tenant transactions and RLS arrive with Milestones 2 and 3; Milestone 5 completes settings, limits and isolation tests | Authentication and RBAC in Milestone 4 already need tenant tables |

A thin web page for sign-in and one board in Milestone 7 was optional and was left out. The whole web app came in
Milestone 11.

**Open:** the brief asks for reports and statistics, but none of the 14 milestones includes them. The tables for them exist since
Milestone 2.

### What the load tests left for Milestones 13 and 14

| Milestone | To do | Why |
|---|---|---|
| 13, done | The images have exactly the packages of the lockfile. `pnpm deploy --legacy` chose versions again | The image could contain something that no test has seen |
| 13, done | A search for weaknesses in our own code on every pull request | [Promised](04-security.md#45-security-testing), and done by hand before |
| 13, done | The script files of earlier releases stay for a week | A page that was open during the release loads parts of itself later |
| 14 | `/v1` and `/realtime` under the address of the web app, over HTTP/2. On a server of our own, Nginx [does it already](../delivery/README.md#nginx) | First visits from far away: [2.9 → 2.4 s](../performance/README.md#the-first-page) |
| 14 | A new API server gets a few requests of our own before the load balancer sends it people | Measured: with 50 boards a second from the start, a new server took 1.1 s for each in its first two seconds, and 20 ms from the seventh on |
| 14 | Load balancer: to the server with the fewest open requests | With taking turns, a slow server collects waiting requests |
| 14 | Health check of the load balancer on `/health/live`, not `/health/ready` | AWS replaces servers that fail it. A failover of the database would restart all of them |
| 14 | The limits for silent connections during real failovers of RDS and ElastiCache. In the parameters of the database, `tcp_keepalives_idle` of a few minutes instead of two hours | Tried here only with containers that lose their network. The database does not notice for two hours that a PgBouncer has disappeared, and keeps its 30 connections |
| 14 | The load test again: 600 requests a second for 15 minutes, 1,200 for a few minutes, and a failover to the second data center meanwhile | [Not provable on a laptop](../performance/README.md#known-limits) |

## 6.4 Branches and releases

Trunk-based: short branches, pull requests, squash merge to `main`. A merge deploys to staging. Production
is a manual promotion of the same image. Unfinished work sits behind feature flags. Long-lived `develop`
and release branches are avoided because they delay integration. How it works is in the [delivery guide](../delivery/README.md).

## 6.5 Common mistakes this design avoids

| Mistake | Consequence | Avoided by |
|---|---|---|
| Setting the tenant per connection | Leaks between tenants through the pool | Transaction scope; leak test in CI |
| App connects as the table owner | Row-level security is silently skipped | Separate owner role and `FORCE ROW LEVEL SECURITY` |
| Foreign keys on `id` alone | Rows linked across tenants | Composite foreign keys |
| Publishing an event after commit | Lost events | Outbox |
| One Redis for cache and queues | Eviction deletes jobs, or a full cache blocks writes | Two instances |
| Roles stored in the token | Removed people keep access | Roles looked up on the server |
| AI service with database access | Injection becomes a data leak | Tool endpoints with the user's permissions |

## 6.6 Milestone 1 checklist

- [x] Requirements analysed, conflicts and assumptions recorded
- [x] Alternatives compared and 13 ADRs written
- [x] High-level, module, request, event, AI and trust-boundary diagrams
- [x] Riskiest assumption tested with a negative control
- [x] Threat model with a test for each threat
- [x] Capacity arithmetic and cost estimate
- [x] Decisions D1 to D4 answered: defaults accepted
- [x] Milestone 1 approved, 2026-12-27

**Next, Milestone 2:** full schema, ER diagrams, SQL migrations with policies and constraints, seed data
with one very large tenant, and database isolation tests that run in Docker.
