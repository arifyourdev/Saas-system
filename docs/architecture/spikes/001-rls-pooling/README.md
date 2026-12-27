# Spike 001: row-level security behind a transaction pooler

Run on 2026-12-27 on a laptop: PostgreSQL 18.7, pgvector 1.0.0 and PgBouncer 1.26.2 in Docker.
The data was 200 organizations and 199,500 tasks. One organization had 100,000 tasks and the others 500.
Timings show relative cost only. They are not production estimates.

## Questions and answers

**1. Does isolation hold when many clients share a few connections?** Yes.

50 clients ran on 2 server connections with prepared statements for 10 seconds.

| Script | Transactions | Failures |
|---|---|---|
| `tenant.sql`: sees exactly its own 500 rows | 14,018 | 0 |
| `no-context.sql`: with no tenant set, sees 0 rows | 4,672 | 0 |

**2. Would the test notice a leak?** Yes. `leaky.sql` sets the tenant for the session instead of the
transaction. Clients then saw another tenant's rows and aborted immediately.

**3. Can a request reach another tenant on purpose?** No. With tenant B set, selecting tenant A's rows
returned 0, updating them changed 0, and inserting a row for tenant A was rejected by the policy.

**4. Do indexes still work under row-level security?** Lists do. Full-text search does not.

| Query, 100,000-task tenant | Plan | Time |
|---|---|---|
| List by status, 50 rows | Index-only scan on `(org_id, status, id)` | 0.1 ms |
| Full-text search, direct | Reads all 100,000 rows and filters | 23 ms |
| Full-text search, through a function | Bitmap scan on `GIN (org_id, tsv)` | 0.6 ms |

PostgreSQL will not run the text-match operator before the security check, because the operator is not
marked leakproof. The text index is therefore ignored, and cost grows with the size of the tenant.

**5. Is there a safe way around that?** Yes. `search_task_ids` runs as a separate role and applies the
tenant filter itself, from the same setting. It returns only IDs, and the caller reads the rows under
normal policies. With no tenant set it returns nothing. `search-function-no-bypassrls.sql` shows it works
with an ordinary role and policy, without the `BYPASSRLS` attribute.

## Consequences

- Set tenant context per transaction only. CI must run the leak test through PgBouncer.
- Any index using a non-leakproof operator needs the function pattern. Check `pg_proc.proleakproof`.
- Search functions are security-sensitive: few, reviewed, and covered by isolation tests.

## Not tested

RDS itself, vector index recall under tenant filters (Milestone 10), and production-scale load
(Milestone 12).

## Reproduce

Load `setup.sql` as a superuser, then run through PgBouncer in transaction mode with
`max_prepared_statements` above 0:

```bash
pgbench -n -h <pgbouncer> -U app -M prepared -c 50 -j 50 -T 10 \
  -f tenant.sql@3 -f no-context.sql@1 postgres
```

Keep `-j` equal to `-c`. In prepared mode, a pgbench thread that drives several clients can block on one
while another of its clients holds the connection it needs, and the run hangs.
