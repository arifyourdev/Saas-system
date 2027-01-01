# 2. System architecture

## 2.1 Context

```mermaid
flowchart LR
  member([Member]) --> app
  admin([Organization admin]) --> app
  operator([Platform operator]) --> app
  app[SaaS platform]
  app --> stripe[Payment provider]
  app --> llm[OpenAI: model and vectors]
  app --> mail[Email provider]
  app --> oauth[Google and GitHub sign-in]
  stripe -- webhooks --> app
```

## 2.2 Containers

```mermaid
flowchart TB
  browser([Browser])
  subgraph edge[Edge]
    cf[CloudFront and WAF]
    alb[Load balancer, TLS]
  end
  subgraph private[Private subnets, ECS Fargate]
    web[web<br/>Next.js]
    api[api<br/>NestJS REST]
    rt[realtime<br/>NestJS WebSocket]
    wk[worker<br/>NestJS jobs, outbox relay, schedules]
    ai[ai<br/>FastAPI and agent workers]
    pgb[PgBouncer]
  end
  subgraph data[Data subnets]
    pg[(PostgreSQL 18<br/>pgvector, Multi-AZ)]
    rq[(Redis: queues<br/>noeviction)]
    rc[(Redis: cache, limits,<br/>presence, pub/sub)]
  end
  s3[(S3 attachments)]
  browser --> cf --> alb
  browser -- presigned upload --> s3
  alb --> web
  alb --> api
  alb --> rt
  api --> pgb
  wk --> pgb
  rt --> pgb
  ai --> pgb
  pgb --> pg
  api --> rc
  rt --> rc
  wk --> rq
  wk --> rc
  api -- start run --> ai
  wk -- decisions, texts to index --> ai
  ai -- tool calls with delegated token --> api
  ai --> ext[OpenAI]
```

`api`, `realtime` and `worker` are the same codebase and image, started with different entry points.
They scale separately because their loads differ: request CPU, open connections and queue depth. This
gives most of the operational benefit of separate services without network calls between modules.

`ai` is a separate service from the first day. It is in Python, its work runs for minutes rather than
milliseconds, and it handles untrusted text, so it should not hold credentials to core data.

## 2.3 Modules inside the monolith

```mermaid
flowchart LR
  identity --> orgs[organizations]
  orgs --> access
  access --> projects
  projects --> tasks
  tasks --> collab[collaboration]
  tasks -. events .-> notifications
  tasks -. events .-> analytics
  tasks -. events .-> aicontext[ai-gateway]
  billing -. events .-> entitlements
  entitlements --> projects
  access --> audit
```

Solid arrows are in-process calls. Dotted arrows are events.

| Module | Owns | Publishes | Extraction |
|---|---|---|---|
| identity | users, credentials, MFA, sessions, devices | `user.registered`, `session.revoked` | Late |
| organizations | organizations, members, teams, invitations | `member.added`, `member.removed` | Never planned |
| access | roles, permissions, assignments | `role.changed` | Stays with organizations |
| projects | projects, milestones, project members | `project.*` | Never planned |
| tasks | tasks, dependencies, labels, activity | `task.*` | Never planned |
| collaboration | comments, attachments, mentions | `comment.created`, `file.ready` | Possible |
| notifications | notifications, preferences | `notification.created` | Second candidate |
| billing | subscriptions, invoices, payments, webhook inbox | `subscription.changed`, `billing.*` | Third candidate |
| entitlements | plan limits, usage counters | `usage.warned` | With billing |
| analytics | rollup tables, saved reports | none | First candidate |
| audit | audit log, login history, alerts | `security.alert` | Possible |
| ai-gateway | tool endpoints, proposals, delegated tokens | `ai.proposal.approved` | The AI service is already separate |

Four rules keep the boundaries real. The first two are enforced by an import-boundary check in CI.

1. A module imports only another module's public interface, never its internals.
2. Only the owning module writes to its tables. `analytics` may read others through SQL views.
3. If the user needs the answer now, make a direct call. If other modules merely react, publish an event.
4. Within a module: controller, use case, domain, repository. Simple reads go straight from use case to
   query. Interfaces exist only where there is a second implementation. Payments, email, storage and the
   model provider each have one class that knows them, which another provider would replace.

**Extraction triggers.** A module becomes a service when it needs a different runtime, its load forces
wasteful scaling of the rest, or a separate team owns it. Module size alone is not a reason.

## 2.4 Life of a request

```mermaid
sequenceDiagram
  participant C as Browser
  participant A as api
  participant R as Redis cache
  participant P as PostgreSQL
  C->>A: PATCH /v1/orgs/{orgId}/tasks/{id}, If-Match, Bearer token
  A->>A: Verify signature and expiry
  A->>R: Session live? Rate limit? Cached permissions?
  A->>A: Member of orgId? If not, 404
  A->>A: Validate body, check permission
  A->>P: BEGIN, set app.org_id for this transaction
  A->>P: UPDATE where id and version match
  A->>P: INSERT activity and outbox event
  A->>P: COMMIT
  A-->>C: 200 with new version
```

- `If-Match` carries the row version. A stale edit gets `412` and the client reloads, so two people
  cannot silently overwrite each other.
- `POST` requests accept an `Idempotency-Key`. The key, a hash of the request and the response are kept
  for 24 hours. The same key with a different body gets `422`.
- Errors use the RFC 9457 problem format with a stable `code` and the trace ID.
- Lists use cursor pagination. Offset pagination slows with depth and skips rows when data changes.

## 2.5 Multi-tenancy

| | Shared schema | Schema per tenant | Database per tenant |
|---|---|---|---|
| Isolation | Enforced by policy, one mistake from a leak unless layered | Stronger, depends on `search_path` | Strongest |
| Cost for 10,000 small tenants | Lowest | Medium | Very high |
| Migrations | One | One per tenant, with partial failures | One per tenant, with version drift |
| Connection pooling | Shared | Shared, with care | One pool per tenant |
| Noisy neighbours | Shared, needs limits | Shared | Separate |
| Restore one tenant | Hard, needs export tooling | Moderate | Easy |
| Cross-tenant analytics | Easy | Awkward | Needs a pipeline |

**Recommendation: shared schema with row-level security**, plus the option to move one enterprise tenant
to its own database later. A Free plan makes tenants numerous and mostly small, which rules out the other
two as a default. Details are in [ADR 0002](../adr/0002-tenancy-shared-schema-rls.md).

Isolation has five layers, and each must hold when the one above it fails:

| Layer | Mechanism | Stops |
|---|---|---|
| 1. Route | `orgId` in the path, membership checked before any handler | Changing the ID in the URL |
| 2. Permission | Role check for the action and project | Members exceeding their role |
| 3. Query | Data access is only possible through a tenant transaction | A developer forgetting the tenant |
| 4. Row-level security | Policy on every tenant table; the app role does not own the tables | A forgotten `WHERE` clause, SQL injection |
| 5. Composite foreign keys | `(org_id, project_id)` references `(org_id, id)` | Linking a row to another tenant's row |

Layer 5 is easy to miss. PostgreSQL runs foreign-key checks without applying row-level security, so a
simple foreign key would accept an ID from another tenant and reveal whether it exists.

The organization is in the path rather than in a header or token. It is visible in logs, works with two
tabs open on different organizations, and switching needs no new token. Someone who is not a member gets
`404`, not `403`, so IDs cannot be probed.

Tenant context follows the work outside requests too: queue jobs carry `org_id` and the worker opens the
same tenant transaction, WebSocket rooms are named by organization, cache keys start with
`org:{id}:`, S3 keys start with `org/{id}/`, and AI runs hold a token limited to one organization.

A few processes must look across tenants: the outbox relay, the AI run claimer and scheduled jobs. Each
gets its own database role, with a policy on only the tables it needs.

**Verified:** [spike 001](spikes/001-rls-pooling/README.md) pushed 18,690 transactions from 50 clients
through 2 shared connections with no leak. A deliberately broken variant was caught at once.

## 2.6 Caching

| Data | Where | Lifetime | Invalidated by |
|---|---|---|---|
| Static assets | CloudFront | 1 year, hashed names | New build |
| Session status, permissions, plan limits | Redis | 60 seconds | Deleted on change |
| Dashboard results | Redis | 5 minutes | Expiry |
| Server data in the browser | TanStack Query | Per query | WebSocket hints |
| Task lists and boards | Not cached in Redis | | |

Task lists stay uncached on purpose. They change often, vary by user and filter, and a suitable index
answers them quickly. Expensive keys use a short lock and a randomized lifetime, so many requests do not
rebuild the same value at once.

## 2.7 Events and background work

```mermaid
flowchart LR
  uc[Use case] -->|same transaction| db[(Data and outbox)]
  db --> relay[Outbox relay]
  relay --> q1[Queue: notifications]
  relay --> q2[Queue: analytics]
  relay --> q3[Queue: file scans]
  relay --> q4[Queue: ai-indexing]
  relay --> ps[Pub/Sub hint to realtime]
  q1 --> c1[Consumer]
  c1 -->|record event ID and effect<br/>in one transaction| db
  c1 -- retries exhausted --> dlq[Failed jobs: alert, inspect, replay]
```

Writing to the database and then to a queue can lose the event if the process dies in between. The outbox
stores the event in the same transaction as the change, and a relay publishes it afterwards.

| Concern | Approach |
|---|---|
| Delivery | At least once |
| Duplicates | Each consumer stores `(consumer, event_id)` with a unique key, in the transaction that applies the effect |
| Order | Not global. Events carry the entity version and consumers ignore older ones |
| Retries | Exponential backoff with jitter, 5 attempts. Events that cannot be read fail immediately |
| Dead letters | Failed jobs are kept, raise an alert and can be replayed by an operator |
| Redis loses jobs | A sweeper republishes events that a required consumer has not recorded within 5 minutes |
| Tenant fairness | Each organization has its own line in every queue, so one bulk import cannot block others |
| Backpressure | When a queue is too old, bulk operations return `429` with `Retry-After`; normal edits continue |
| Locks | Prefer row locks and transaction-level advisory locks. A Redis lock may avoid duplicate work but never guards correctness |

The relay claims unpublished rows with `FOR UPDATE SKIP LOCKED`. The tempting shortcut of remembering the
last ID published is wrong: IDs are assigned before commit, so a slow transaction commits behind the
cursor and its event is never sent.

**Synchronous or asynchronous?** Synchronous when the user needs the result to continue, or when the rule
must hold at commit: permissions, plan limits, dependency cycles. Asynchronous when the effect can arrive
a second later or calls another company: email, webhooks, rollups, search embeddings, AI.

## 2.8 Real-time

1. The browser opens a WebSocket and authenticates in the handshake.
2. It asks to join a project room. The server checks permission, as the REST API does.
3. After commit, the relay publishes a small hint: event type, entity ID, new version.
4. Every `realtime` instance receives it through Redis Pub/Sub and passes it to its members of that room.
5. The browser refetches through REST, unless it already shows that version.

Hints carry no task content, so a lost message costs a refetch and a wrong room reveals no content. After
a reconnect, or when the server noticed a gap, the client refetches its open views. Losing access to a project
ends listening to it, and revoking a session closes the connection. Presence is an entry in Redis with a
30-second lifetime, renewed by the instance that holds the connection. See the [guide](../realtime/README.md).

## 2.9 When things fail

| Failure | What users see | How it recovers |
|---|---|---|
| One API instance dies | A few failed requests, retried by the client | Load balancer removes it, ECS replaces it |
| Database primary fails | Errors for roughly one to two minutes | Multi-AZ failover, pools reconnect |
| A computer disappears without closing its connections | Pages wait for some seconds, or repeat what failed | Every connection has a limit for silence, and the next attempt finds the successor |
| Redis cache is down | Slower pages; live updates pause and clients poll | Reads go to PostgreSQL. General limits fail open, login limits fall back to a stricter in-process limit |
| Redis queue is down | Emails and rollups are delayed, edits still work | Events wait in the outbox, then drain |
| Model provider is down | AI features show as unavailable, everything else works | Circuit breaker, runs resume later |
| Payment provider is down | Checkout unavailable; current plans keep working | Webhooks are retried by the provider and reconciled nightly |
| A bad release | Errors on a small share of traffic | Health alarms roll back automatically |
| Region is lost | Outage | Restore from cross-region backups, target 1 hour |

Every remote call has a timeout, also those that share a connection which stays open: without a limit for
silence, they wait for a quarter of an hour when the other computer disappears. The
[failure tests](../performance/README.md#when-a-computer-disappears) try both. Retries apply only to idempotent
calls, use jitter, and happen at one layer only, because retries at several layers multiply.

Migrations expand first and contract later: add, backfill, switch, then remove in a later release. The old
version always runs against the new schema, which is what makes a rollback safe.

## 2.10 Observability

Services emit OpenTelemetry traces, metrics and JSON logs to a collector. Prometheus and Grafana store and
display metrics; logs and traces go to Loki and Tempo. The trace ID crosses HTTP, queue jobs, the outbox
and AI runs, so one user action can be followed end to end.

`org_id` goes on traces and logs but not on metrics, where thousands of tenants would create too many time
series. Alerts follow symptoms users feel, error-budget burn, latency and queue age, rather than CPU.
