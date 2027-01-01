# ADR 0022: Keep the plans of simple queries, and do not wait between statements

Status: accepted, 2026-12-28

## 1. Context

The first load test of Milestone 12 failed at 190 requests a second, with answers after many seconds. Neither the processors of the API nor those of the database were busy enough to explain it.

## 2. Problem

Two costs that no single slow query shows:

- PostgreSQL planned our larger queries again for every request. Planning the board took twice as long as running it.
- Of ten connections, seven waited for our next statement. Every transaction began with two answers that nobody needed: to `begin`, and to setting the organization for row-level security.

## 3. Available alternatives

| Option | Assessment |
|---|---|
| Prepare every statement | PostgreSQL then may keep one plan for all organizations. For lists, the plan of an average organization took 300 ms instead of 3 in one with a million tasks |
| `plan_cache_mode = force_custom_plan` | Safe, but plans everything again, always |
| **Keep the plan of marked queries only** | A person decides, query by query, and a test compares both plans |
| Set the organization once for each connection | One statement less, and the way to leak data between tenants through a shared connection ([ADR 0002](0002-tenancy-shared-schema-rls.md)) |
| Put `begin`, the settings and the query into one statement | Needs values inside SQL text |
| **Send them behind each other without waiting** | PostgreSQL still runs them in order. The driver supports it |

## 4. Selected solution

`keepPlan` marks a query that reads by a complete key and leaves PostgreSQL nothing to choose. Marked queries are prepared under a name made from their text. `pnpm load plans` runs each of them with a fresh and with a kept plan, in an organization with a million tasks and in one with 42.

A transaction sends `begin`, its settings and the first query as one message. The answers are checked before it commits. If the beginning failed, the transaction is rolled back and reports that error, not the ones that followed from it.

## 5. Reasons for selection

Both remove work and add no part to the system. Together with better indexes they took the board from 29 to 3 ms of database time, and the connections in use at 300 requests a second from 8.5 to 3.4.

## 6. Advantages

- The database plans less and holds connections for less time
- Row-level security is unchanged: nothing is visible before the settings have arrived, whatever the order of the answers
- Queries without the mark behave as before

## 7. Disadvantages

- Marking the wrong query can make it slow for large organizations only, which nobody notices on a small test database
- An error at the beginning of a transaction shows up one step later
- PgBouncer must know at least as many prepared statements as we name (`max_prepared_statements`)

## 8. Scalability implications

A connection of the pool serves more requests, so fewer are needed for the same load. The number of marked statements is limited to 150 for each connection.

## 9. Security implications

The organization is still set inside each transaction, as a parameter. The test in which 400 transactions of two organizations share five connections, some of them failing half way, runs unchanged.

## 10. Future migration strategy

Remove the mark from a query, and it is planned each time again. `pipeline: true` in `transaction.ts` is one option of the driver and can be switched off.
