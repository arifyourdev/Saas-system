#!/bin/bash
# Races that a single session cannot show, and the leak test through PgBouncer.
q() { psql -X -q -At -v ON_ERROR_STOP=1 "$@"; }
result() { if [ "$1" = "$2" ]; then echo "ok - $3"; else echo "not ok - $3 (expected $2, got $1)"; fi; }
ctx="SET LOCAL ROLE app_core; SELECT test.act_as('b') \\g /dev/null"

# Two transactions overlap: each does its half, waits, then commits. Prints how many committed.
race() {
  local dir; dir=$(mktemp -d)
  for i in 1 2; do
    local body; [ $i = 1 ] && body=$1 || body=$2
    printf 'BEGIN;\n%s\n%s\nSELECT pg_sleep(0.7) \\g /dev/null\nCOMMIT;\n\\echo committed\n' "$ctx" "$body" | q > "$dir/$i" 2> "$dir/$i.err" &
  done
  wait; cat "$dir"/1 "$dir"/2 | grep -c committed
}

dep() { echo "INSERT INTO core.task_dependencies (org_id, blocker_task_id, blocked_task_id, created_by) VALUES (test.id('b','org'), test.id('b','$1'), test.id('b','$2'), test.id('b','owner'));"; }
result "$(race "$(dep task2 task3)" "$(dep task3 task2)")" 1 "two halves of a dependency cycle cannot both commit"

q -c "UPDATE core.organization_members SET role_id = (SELECT id FROM core.roles WHERE org_id = test.id('b','org') AND system_key = 'owner') WHERE org_id = test.id('b','org')"
leave() { echo "UPDATE core.organization_members SET status = 'removed', removed_at = now() WHERE user_id = test.id('b','$1');"; }
result "$(race "$(leave owner)" "$(leave dev)")" 1 "two owners leaving at once cannot both succeed"

result "$(race "UPDATE core.tasks SET title = 'x' WHERE id = test.id('b','task3') AND version = 1;" "UPDATE core.tasks SET title = 'y' WHERE id = test.id('b','task3') AND version = 1;")" 2 "competing edits both finish"
result "$(q -c "SELECT version FROM core.tasks WHERE id = test.id('b','task3')")" 2 "but only one of them is applied"

# 20 clients create 400 tasks' numbers in one project: no gaps, no duplicates, no deadlocks.
q -c "CREATE TABLE test.numbers (n int); GRANT INSERT ON test.numbers TO app_core;"
cat > /tmp/number.sql <<'S'
BEGIN;
SELECT test.act_as('b');
WITH c AS (UPDATE core.project_counters SET last_task_number = last_task_number + 1 WHERE project_id = test.id('b', 'project') RETURNING last_task_number)
INSERT INTO test.numbers SELECT last_task_number FROM c;
COMMIT;
S
PGPASSWORD=$APP_CORE_PASSWORD PGHOST=pgbouncer PGPORT=6432 PGUSER=app_core timeout 30 pgbench -n -M prepared -c 20 -j 20 -t 20 -f /tmp/number.sql saas > /tmp/n.log 2>&1
result "$(q -c "SELECT count(*) || ' ' || count(DISTINCT n) || ' ' || max(n) - min(n) + 1 FROM test.numbers")" "400 400 400" "task numbers are unique and have no gaps"

# Leak test: 40 clients share 10 server connections and switch organization on every transaction. Any row of
# the wrong tenant, or any row at all without a tenant, divides by zero and aborts the client.
cat > /tmp/tenant.sql <<'S'
\set pick random(0, 1)
BEGIN;
SELECT set_config('app.org_id', test.id(CASE :pick::int WHEN 0 THEN 'a' ELSE 'b' END, 'org')::text, true);
SELECT 1 / (CASE WHEN count(*) = 4 AND bool_and(org_id = test.id(CASE :pick::int WHEN 0 THEN 'a' ELSE 'b' END, 'org')) THEN 1 ELSE 0 END) FROM core.tasks;
COMMIT;
S
echo "SELECT 1 / (CASE WHEN count(*) = 0 THEN 1 ELSE 0 END) FROM core.tasks;" > /tmp/none.sql
sed "s/::text, true)/::text, false)/" /tmp/tenant.sql > /tmp/leaky.sql
bench() { PGPASSWORD=$APP_CORE_PASSWORD PGHOST=pgbouncer PGPORT=6432 PGUSER=app_core timeout 30 pgbench -n -M prepared -c 40 -j 40 -T "$1" -f "$2@3" -f /tmp/none.sql@1 saas 2>&1; }
out=$(bench 5 /tmp/tenant.sql); done_n=$(echo "$out" | sed -n 's/^number of transactions actually processed: \([0-9]*\)$/\1/p' | head -1)
if ! echo "$out" | grep -qE "aborted|rror" && [ "${done_n:-0}" -gt 1000 ]; then echo "ok - no leak through PgBouncer in $done_n transactions"; else echo "not ok - leak test"; echo "$out" | grep -E "ERROR|error" | sort | uniq -c | head -5; fi
if bench 2 /tmp/leaky.sql | grep -q "division by zero"; then echo "ok - the leak test does catch session-level context"; else echo "not ok - the leak test missed a deliberate leak"; fi
