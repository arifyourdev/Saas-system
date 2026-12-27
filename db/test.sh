#!/bin/sh
# Runs the database tests in a throwaway environment and removes it afterwards.
cd "$(dirname "$0")/.." || exit 1
dc="docker compose -p saas-test -f infra/compose/compose.yaml -f infra/compose/compose.test.yaml"
$dc up --quiet-pull --no-log-prefix --attach db-test --attach migrate --exit-code-from db-test db-test; code=$?
[ "$code" -eq 0 ] || $dc logs --no-log-prefix --tail 30 postgres
$dc down -v --remove-orphans >/dev/null 2>&1
exit $code
