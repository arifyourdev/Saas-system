# Database design

Milestone 2, extended by every milestone since. PostgreSQL 18, 68 tables in three schemas, built by 23 SQL migrations.

- [Table reference and ER diagrams](tables.md): every column, key, index and check, generated from the database
- [Migrations](../../db/migrations) and [role setup](../../db/bootstrap/00_roles.sql)
- [Tests](../../db/tests)

## Commands

Run from the repository root. Docker is the only requirement.

```bash
# Start PostgreSQL and PgBouncer, then apply migrations
docker compose -f infra/compose/compose.yaml up -d --wait postgres pgbouncer
docker compose -f infra/compose/compose.yaml run --rm migrate

# Load the demo organization
docker compose -f infra/compose/compose.yaml exec postgres psql -U postgres -d saas -q -f /db/seed/dev.sql

# Run the tests in a throwaway database, about 20 seconds (Git Bash)
sh db/test.sh
```

The first three commands also work in PowerShell. PostgreSQL listens on `localhost:54320` and PgBouncer on
`localhost:64320`, chosen to avoid clashing with other projects. Passwords are local defaults. To
change a port or password, copy [.env.example](../../.env.example) to `.env` and add `--env-file .env` after
`docker compose`. Since Milestone 3, `pnpm dev:infra` does all of this in one step.

## How the parts relate

```mermaid
flowchart LR
  subgraph identity[identity schema]
    users --- credentials[credentials, sessions,<br/>MFA, login history]
  end
  subgraph core[core schema, by tenant]
    organizations --> members[members, roles, teams]
    organizations --> projects --> tasks
    tasks --> collab[comments, files,<br/>activity]
    organizations --> billing[subscriptions,<br/>invoices, usage]
    organizations --> audit[audit log, alerts]
    projects --> proposals[ai_proposals]
  end
  subgraph ai[ai schema, by tenant]
    conversations --> runs --> steps[messages, steps]
    chunks
  end
  users --> members
  runs -. ID only .-> proposals
```

## Who can touch what

| Role | Used by | Can reach | Cannot reach |
|---|---|---|---|
| `app_core` | API, real-time, worker | `core` tables of one tenant; names of colleagues | Password hashes, sessions, AI transcripts, other tenants |
| `app_identity` | Identity module only | `identity` | Tenant data |
| `app_system` | Outbox relay, schedules | Outbox, clean-up of the webhook inbox, list of organizations | Tenant content |
| `app_ai` | AI service | `ai` tables of one tenant | `core` and `identity` |
| `saas_owner` | Migrations | Owns everything, but policies still hide rows from it | |
| `saas_maintenance`, `saas_definer` | Reviewed functions; cannot log in | Stated tables, all tenants | |

Splitting `app_identity` from `app_core` goes further than Milestone 1 proposed. An injection flaw in a task
endpoint now cannot read credentials at all, at the cost of a second small connection pool.

**Setting the tenant.** Open a transaction, then call `set_config('app.org_id', $1, true)` and the same for
`app.user_id`. The final `true` limits it to that transaction. With nothing set, tenant tables look empty.

**Backfills.** Because policies apply to the owner too, a migration that updates tenant rows changes nothing
unless it first runs `SET LOCAL ROLE saas_maintenance`. This is deliberate, but surprising the first time.

## Rules the database enforces

Application code checks these too, for better messages. The database is the final guard, including when two
requests race.

| Rule | Mechanism |
|---|---|
| References stay within a tenant | Every foreign key between tenant tables includes `org_id` |
| Subtasks are one level deep | Foreign key on a generated column, so no trigger and no race |
| A task's status, milestone and parent belong to its project | Foreign keys include `project_id` |
| Dependencies never form a cycle | Trigger, with a lock per organization |
| An organization keeps an active owner | Check at commit, with a row lock |
| A project role cannot be given organization-wide | Role scope is part of the foreign key |
| Built-in roles cannot be edited | Trigger |
| One live subscription, one pending invitation per address, one live refresh token per session | Partial unique indexes |
| History cannot be rewritten | No update or delete rights on audit, activity, AI transcripts and AI costs |
| An applied AI proposal names its approver | Check constraint |

## Normalization

The schema is in third normal form, with these deliberate exceptions:

| Exception | Reason |
|---|---|
| `org_id` on every tenant table | Needed by policies, indexes and foreign keys. Composite keys stop it disagreeing with the parent |
| Daily statistics tables | Dashboards must not scan tasks. They can be rebuilt |
| Copies of invoices and payments | Shown without calling the provider, which stays authoritative |
| `jsonb` for event payloads, transcripts and report definitions | Always read whole; shape varies |
| Built-in roles copied into each organization | One permission query for built-in and custom roles. Changing a built-in role therefore needs a migration that updates every copy |

Status values are text with a check constraint, not enum types. Removing or renaming an enum value is
awkward, while replacing a check is a routine migration.

## Soft delete

| Data | What happens |
|---|---|
| Organizations, projects, tasks, comments, files, AI conversations | `deleted_at` is set, and rows are purged after 30 days |
| Users | Erasure clears personal data and keeps the row, so history still refers to someone |
| Memberships | Status becomes `removed`, and a trigger deletes team and project memberships. Tasks still show who worked on them |
| Invitations | Deleted 90 days after they were accepted, revoked or expired |
| Labels, teams, dependencies and similar | Deleted at once |
| Audit log | Entries are deleted after the period in the plan, and empty months are dropped |
| Login history | Whole months are dropped after 12 months |
| Task history | Kept as long as the task |
| Notifications | Deleted after 90 days, and with their project or task |

A file's row blocks the purge of its task until the S3 object is confirmed deleted. Otherwise the file would
be left in storage with nothing pointing to it.

Queries must still filter on `deleted_at IS NULL`. For tasks, `selectTasks` does so in one place. Tasks of a deleted
project have no mark of their own; they are out of reach because the project is.

## Indexes and measured plans

Most indexes start with `org_id`, because the policy always filters on it. Next come columns compared with
`=`, then the sort columns, then `id` to break ties for cursor pagination. Partial indexes leave out deleted
and completed tasks, which are most of the table.

Measured with 1.2 million tasks, 1 million of them in the tenant being queried, data in memory, on a laptop.
Use the figures to compare plans, not to predict production.

| Query | Index | Time |
|---|---|---|
| One board column, 50 cards | `tasks_board_idx` | 0.07 ms |
| Recently updated tasks, next page | `tasks_recent_idx` | 0.07 ms |
| My open tasks | `tasks_assignee_idx` | 0.09 ms |
| Overdue in the organization | `tasks_due_idx` | 0.08 ms |
| History of a task | `task_activity_task_idx` | 0.11 ms |
| Permissions of a member | primary key | 0.03 ms |
| Search for a rare word, through `app.search_task_ids` | `tasks_search_idx` | 0.65 ms |
| The same search written directly | none usable, reads 1 million rows | 387 ms |

This run also caught a mistake. A second index that supported the status foreign key looked harmless, and the
plan test passed at 100,000 tasks. At 1 million, PostgreSQL chose it for boards and sorted the whole column,
10 times slower. One index now does both jobs, and the test also rejects plans that sort.

`db/tests/200_plans.sql` fails if one of the first six queries stops using its index. To reproduce, load
`/db/seed/volume.sql` with `-v big_tasks=1000000 -v small_orgs=1000 -v small_tasks=200`, which takes about 4 minutes,
then run `/db/tools/explain.sql` from `/db/tools`.

`tasks` has 11 indexes, as large together as the table itself, and each one slows writes a little. At the planned peak of 60 writes a second that is
affordable. In the 15-minute load test of Milestone 12 every one of them was used, so none was removed.

### What the load tests changed

| Finding | Change |
|---|---|
| PostgreSQL takes columns as unrelated. It expected one task in a project of 10,000, so all indexes looked equally good | Extended statistics on `org_id`, `project_id` and `status_id` |
| Planning a board took twice as long as reading it | Queries that read by a complete key keep their plan. [ADR 0022](../adr/0022-statements-under-load.md) |
| The board asked once for each column | One query reads the top of all columns. 29 ms became 3 |
| Joining names before choosing the page read every matching task | Lists pick their page from the tasks alone and look up names after that |
| A word found in 100,000 tasks took a second to rank | A word that is common among the newest tasks is ranked among its newest 1,000 matches. A rare one is searched completely |

A kept plan is made for an organization of average size. Before marking a query, `pnpm load plans` compares it with a fresh plan, in an
organization with a million tasks and in one with 42.

There is no approximate vector index. Search by meaning compares every piece of text of the organization, which
takes about 0.2 seconds for 50,000 pieces. An approximate index answered in 4 ms and missed 13 to 29% of the
nearest pieces, without any error. [ADR 0011](../adr/0011-vector-search.md) has the measurements.

## Connections

PgBouncer keeps up to 30 connections to PostgreSQL for `app_core` and 10 for each other role. At 300 requests a second, 3.4 were in use on
average. All pools together must stay below `max_connections`, which is 100 by default.

`app_core` connects through PgBouncer in transaction mode. Session features such as `LISTEN`, plain `SET` and
session advisory locks are unavailable. Migrations connect directly. Each role has a statement timeout, and a
transaction left idle is ended, so one stuck request cannot hold locks for long. If the computer of the database disappears,
[both sides of PgBouncer notice within seconds](../backend/README.md#decisions-worth-knowing).

## Transactions, locks and deadlocks

- The default isolation level, read committed, is enough. Rules spanning several rows use an explicit lock.
- Edits check a `version` column (`If-Match`), so no lock is held while someone is typing.
- Task numbers come from `project_counters`, updated in the same transaction. Numbers have no gaps, and
  creating tasks in one project happens one at a time, so that transaction must stay short.
- To avoid deadlocks: update rows in order of ID, touch parents before children, and never call another
  service inside a transaction. Retry on `40P01` and `40001`, at most three times, with the whole transaction.

## Partitioning, replicas and growth

`task_activity`, `audit_logs` and `login_events` are partitioned by month. A daily job calls
`app.ensure_month_partitions()` to stay three months ahead. If it stops, rows go to a default partition
instead of failing, and an alert on that partition being non-empty will be added with monitoring.

`tasks` is not partitioned. Its key begins with `org_id`, so partitioning by tenant remains possible.
There are no read replicas at launch, for the reasons in [capacity](../architecture/05-capacity-and-cost.md).

## Changing the schema safely

1. Never edit a migration that has reached a shared environment. Add a new one.
2. Expand, backfill in batches, switch the code, then remove the old column in a later release.
3. On large tables, create indexes with `CREATE INDEX CONCURRENTLY` in a migration marked
   `transaction:false`, and add constraints as `NOT VALID` before validating them.
4. Migrations give up after waiting 5 seconds for a lock, so that they do not block traffic.
5. A new tenant table needs `app.protect_tenant_table`, grants, a comment, a fixture row, a line in
   `app.purge_organization`, and a place in `describe.sql`. Tests or the generator fail if one is missed.

Down migrations are for development. In production, fix problems with a new migration.

## What the tests cover

| File | Checks |
|---|---|
| `010_catalog.sql` | Every table has policies, documentation and keys; references include the tenant; no privileged function is public |
| `020_isolation.sql` | For every tenant table: another tenant cannot read, change, move or delete its rows |
| `030_privileges.sql` | What each role must be refused |
| `040_rules.sql` | The rules above |
| `050_jobs.sql` | AI queue claiming, purging, partitions |
| `060_limits.sql` | Plan limits, overrides, retention |
| `080_files.sql` | Which files are due for deletion, and what goes with a project |
| `090_notifications.sql` | Who may change notifications, their clean-up, and what is told about sessions |
| `100_concurrency.sh` | Races, and tenant leaks through PgBouncer, with a deliberate leak to prove detection |
| `200_plans.sql` | Main queries use their indexes on a 100,000-task tenant |
| `210_search.sql` | Common and rare words, phrases and hidden projects in the search of a large tenant |

## Known limits

- Row-level security separates tenants, not projects. Private projects depend on application checks.
- Local PostgreSQL uses a superuser for setup. `00_roles.sql` has not yet been run on RDS, where the
  administrator has fewer rights. That will be checked in Milestone 14, which brings RDS.
- Purging a very large organization is one long transaction. It is rare, and should run at a quiet time.
