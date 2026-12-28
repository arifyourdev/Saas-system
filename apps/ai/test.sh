#!/bin/sh
# Checks style and types of the AI service and runs its tests, in a throwaway environment that is removed afterwards.
# Needs Docker and no Python.
cd "$(dirname "$0")/../.." || exit 1
dc="docker compose -p saas-test-ai -f infra/compose/compose.yaml -f infra/compose/compose.test.yaml"
$dc build --quiet ai-test || exit 1
$dc up --quiet-pull --no-log-prefix --attach ai-test --exit-code-from ai-test ai-test; code=$?
[ "$code" -eq 0 ] || $dc logs --no-log-prefix --tail 30 postgres
$dc down -v --remove-orphans >/dev/null 2>&1
exit $code
