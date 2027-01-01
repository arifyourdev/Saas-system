# Backend structure

Milestone 3. The NestJS application that every later module plugs into: tenant-safe database access, events,
errors, logging, tracing, health checks, a container image and CI.

It has one real endpoint, `GET /v1/plans`. That endpoint uses every layer, so it doubles as the pattern to copy.

## Commands

Run from the repository root. Needs Docker, Node.js 24.11.1 or later, and pnpm 11 (`npm install -g pnpm@11.29.1`).

```bash
pnpm install
pnpm setup:env             # creates .env with generated keys; never committed
pnpm dev:infra             # PostgreSQL, PgBouncer, two Redis, Mailpit, migrations
pnpm build
pnpm dev:api               # http://localhost:3000/v1/plans
pnpm dev:worker            # second terminal; health on port 3001
pnpm dev:realtime          # third terminal; WebSockets on port 3002
pnpm dev:build             # fourth terminal; recompiles on save, which restarts the others
```

| Command | What it checks or makes | Needs Docker |
|---|---|---|
| `pnpm check` | Types, lint, formatting, module boundaries, unit tests | No |
| `pnpm test:integration` | The application against real PostgreSQL, PgBouncer and Redis, in throwaway containers | Yes |
| `pnpm test:db` | Migrations and database rules (Milestone 2). Needs Git Bash on Windows | Yes |
| `pnpm generate:db` | [Table types](../../apps/core/src/platform/database/schema.ts) from the migrated local database | Yes |
| `pnpm generate:openapi` | [API description](../api/openapi.json) from the code | No |

`KEEP_TEST_ENV=1 pnpm test:integration` leaves the test containers running, so the next run starts faster.

To run the built image instead of local Node.js:
`docker compose --env-file .env -f infra/compose/compose.yaml --profile app up --build`.

## Folders

```text
packages/contracts/src/      Zod schemas shared with the web app: problem format, plans
apps/core/
├── Dockerfile               One image; the command picks api, worker or realtime
├── src/
│   ├── main-api.ts          Starts the API
│   ├── main-worker.ts       Starts the worker
│   ├── main-realtime.ts     Starts the process that holds WebSocket connections
│   ├── api.module.ts        Which modules the API serves
│   ├── worker.module.ts     Which event consumers the worker runs
│   ├── modules/audit/       The smallest complete module, good as an example
│   │   ├── index.ts         Its public interface; other modules may import only this
│   │   ├── http/            Controllers
│   │   └── application/     Use cases
│   └── platform/            Shared machinery; knows nothing about modules
│       ├── config/          Environment variables, checked at startup
│       ├── database/        CoreDb (one tenant), SystemDb (worker jobs), generated types
│       ├── errors/          AppError and the problem format
│       ├── events/          Outbox, relay, queues, consumers, live updates
│       ├── health/  http/  logging/  maintenance/  queue/  telemetry/  context/
└── test/unit, test/integration
```

`domain/` and `infrastructure/` folders appear in a module when it has rules or adapters to put there. `audit`
has neither, [`billing`](../billing/README.md) has both. For the `realtime` process see [live updates](../realtime/README.md).

## How a request passes through

```mermaid
flowchart LR
  req([Request]) --> busy[Too much at once?] --> limit[Rate limit by IP] --> guard[Access guard<br/>closed by default] --> pipe[Check input<br/>Zod schema]
  pipe --> ctl[Controller] --> uc[Use case] --> tx[CoreDb transaction<br/>sets the tenant]
  tx --> db[(PostgreSQL<br/>row-level security)]
  uc --> ser[Filter output<br/>Zod schema] --> res([Response])
  busy & limit & guard & pipe & uc -. any error .-> prob[Problem format<br/>with request ID]
```

## Decisions worth knowing

**Forgetting something should fail safely.** Each likely omission is caught without relying on review:

| If someone forgets to... | Then |
|---|---|
| Set the tenant | It does not compile: `CoreDb` only offers `tenant`, `user` and `anonymous`, never a bare connection |
| Protect a route | It stays closed. See [protecting a route](../identity-access/README.md#protecting-a-route) |
| Check an input | Lint fails: `@Body`, `@Query`, `@Param` and `@Headers` need a schema |
| Hide a new column | It is not returned: only fields in the response schema leave the API |
| Respect a module's boundary | CI fails: see [the rules](../../.dependency-cruiser.cjs) |
| Pass on an open transaction | It throws, instead of taking a second connection and committing separately |

**One schema does three jobs.** The Zod schema in `contracts` checks input, filters output and produces the
OpenAPI file, so documentation cannot drift from behaviour. See [ADR 0014](../adr/0014-http-layer.md).

**Transactions may run more than once.** `CoreDb` retries after a deadlock or serialization failure, up to three
attempts. Code inside a transaction must therefore only touch the database. To call another service, record an
event.

**Events are delivered at least once and applied once.** The relay queues first and marks as published second,
so a crash repeats an event rather than losing it. The consumer records the event ID in the same transaction as
its effect, so a repeat does nothing. This covers database effects only. Emails and API calls belong in an
`ExternalConsumer`, which runs outside a transaction. They can repeat, so pass the event ID as idempotency key.

**The rate limit fails open, health checks separate alive from ready.** If the cache is down, requests continue
without a general limit. Sign-in limits keep working. `/health/live` ignores the database on
purpose: restarting every API because the database is failing over would make an outage longer.

**A server refuses what it cannot answer soon.** It takes on 100 requests at once and answers the next one with `503` and a time to
come back, reports first. A place is free when the work is done, even if the client has given up by then. One organization can
fill 60% of a server. Database connections are shared out in one line, in which an
organization that holds 30% of them is passed over. What reads thousands of rows, such as a report, says so with
`tenant(scope, work, { heavy: true })`. It runs one at a time for each organization, with a rest in between, and at most ten more wait.
[ADR 0023](../adr/0023-overload.md)

**Nobody waits for a connection that has gone silent.** A program that crashes still has an operating system, which closes its
connections. A computer that loses its power or its network closes nothing, and whoever asked it something waits for a quarter of an hour
by default. So the servers give up PostgreSQL after 20 seconds without an answer (`answerWithin`) and Redis after 2 (`socketTimeout`), and
PgBouncer gives up a silent database after 10. Then they connect again and find the successor. Upkeep has a database connection of its own that
may take half an hour. Give every new connection such a limit.

**Frequent queries keep their plan.** PostgreSQL plans most queries again each time, which is right when their best plan depends on the
size of the organization. Queries marked with `keepPlan` read by a complete key and are planned once. Compare both plans with
`pnpm load plans` before marking another. [ADR 0022](../adr/0022-statements-under-load.md)

**Logs hold no personal data by design.** They record the route pattern rather than the URL, and drop the parts
of PostgreSQL errors that quote row values. Known secret field names are also masked, as a safety net. A request whose
client gave up before the answer has the status 499, as in Nginx. Many of these mean that something is slow.

**One ID to follow.** When tracing is on, the request ID, the trace ID and the ID in an error are the same value.
The trace continues through the outbox into the worker.

## Environment variables

| Variable | Used by | Default | Meaning |
|---|---|---|---|
| `NODE_ENV` | Both | Required | `development`, `test` or `production` |
| `DATABASE_URL_CORE` | Both | Required | `app_core` through PgBouncer |
| `DATABASE_URL_IDENTITY` and other sign-in settings | Both | | See [authentication](../identity-access/README.md#environment-variables) |
| `DATABASE_URL_SYSTEM` | Worker | Required | `app_system` through PgBouncer. The API is never given this |
| `REDIS_CACHE_URL` | All | Required | Sessions, permissions, limits; may evict |
| `REDIS_QUEUE_URL` | Worker | Required | Jobs; must not evict |
| `PORT`, `WORKER_PORT` | API, worker | 3000, 3001 | |
| `DATABASE_POOL_SIZE` | Both | 10 | Connections to PgBouncer for each process |
| `MAX_REQUESTS_AT_ONCE` | API | 100 | What one server takes on before it answers `503`. About as many as it answers in a second |
| `RATE_LIMIT_PER_MINUTE` | API | 3000 | For each IP address |
| `USER_RATE_LIMIT_PER_MINUTE` | API | 300 | For each signed-in person. See [quotas](../tenancy/README.md#request-quotas) |
| `TRUSTED_PROXY_HOPS` | API | 0 | Proxies in front of the API. Too high lets clients forge their address |
| `CORS_ORIGINS` | API | None | Comma-separated. `*` is refused. Only these can sign in |
| `LOG_LEVEL` | Both | `info` | |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | Both | Off | Where to send traces and metrics |

A missing or wrong value stops the program at startup. The message names the variable but not its value.

## Scheduled upkeep

| Task | When (UTC) | Does |
|---|---|---|
| `republish-unprocessed-events` | Every minute | Queues events of the last 15 minutes again if a consumer has not recorded them after 5 minutes. The time that it waits on purpose, as before an email, does not count |
| `republish-events-of-a-day` | Hourly | The same for a whole day, for what had already waited for long |
| `delete-old-events` | Hourly | Removes published events after 7 days, processing records after 21, webhook IDs after 30, expired idempotency keys |
| `delete-files` | Hourly, at minute 40 | Asks the worker to delete unfinished uploads after a day, and files of anything deleted 30 days ago |
| `compare-billing` | Hourly, at minute 25 | Asks the worker to compare a part of the paying organizations with Stripe, and those that may be waiting for a purchase |
| `clean-up-identity` | 01:40 | Removes old sessions and links, and addresses that never finished registering |
| `create-partitions` | 01:10 | Keeps monthly partitions three months ahead |
| `purge-soft-deleted` | 02:30 | Removes rows deleted more than 30 days ago |
| `purge-closed-organizations` | 02:50 | Removes organizations closed more than 30 days ago |
| `apply-retention` | 03:10 | Removes audit entries past the plan's period, sign-in history after 12 months, invitations 90 days after they ended, and notifications after 90 days |

An organization or task is purged only after its files are gone from storage. `delete-files` asks for that first.

## Adding a module

1. Put request and response schemas in `packages/contracts`.
2. Create `modules/<name>` with `index.ts`, `http/` and `application/`. Copy `audit`.
3. Open data access with `db.tenant({ orgId, userId }, (tx) => ...)`. Have repositories ask for a `TenantTx`.
4. To announce a change, call `appendEvent(tx, ...)` in the same transaction.
5. To let open pages follow it, list its type in `modules/realtime/domain/hints.ts` and in the contract.
6. To react to one, write an `EventConsumer`, or an `ExternalConsumer` if it sends email or calls a service,
   and list it in `worker.module.ts`. A new consumer also receives
   matching events from the last day.
7. If a plan limits it, call `requireRoom` in the same transaction. See [limits](../tenancy/README.md#limits).
8. Register the module in `api.module.ts`, then run `pnpm generate:openapi`.

## Common mistakes

| Mistake | Result |
|---|---|
| Calling a service or sending email inside a transaction | Repeated on retry, and locks are held while waiting |
| Renaming an event consumer | It gets a new queue and applies the last day of events again |
| Using `REDIS_CACHE_URL` for jobs | Jobs disappear when memory fills |
| Starting without `--import ./dist/instrumentation.js` | The app works, but traces miss the database |
| Upgrading OpenTelemetry without `import-in-the-middle` | The same; the versions must match. The tracing test catches it |
| Editing `schema.ts` by hand | CI regenerates it and fails on the difference |
| Pointing a load balancer's restart check at `/health/ready` | A database failover restarts every healthy API |
| Marking a query with `keepPlan` because it runs often | It can take a hundred times longer in a large organization, and nobody notices on a small database |
| A new report without `@CanWait()` | Under overload it takes the place of somebody who wants to open a task |

## Known limits

- CI is written and checked with a workflow linter. Whether it passes on GitHub has not been confirmed yet.
- Dead letters are kept, logged and counted, but replaying one needs code. An operator command comes with
  monitoring in Milestone 14.
- Each organization has its own line in the queues, but no limit on how many of its jobs run at the same time. Ten long
  jobs of one organization can keep others waiting until the first of them is done.

## Checklist

- [x] API and worker start, answer and stop cleanly from one non-root image
- [x] Tenant scope is required by the compiler and proven through PgBouncer
- [x] Outbox delivery proven for crash, duplicate, failure, lost job and Redis outage
- [x] Errors, input checks, output filtering, rate limits and CORS tested
- [x] A request is traced from HTTP to SQL under the ID the client sees
- [x] Boundary and input rules proven to fail on planted violations
- [x] Clean checkout builds and passes on Linux with Node.js 26
- [x] Image has no fixable high or critical vulnerabilities; no secrets found in the repository
- [ ] CI run on GitHub
- [x] Milestone 3 approved, 2026-12-27
