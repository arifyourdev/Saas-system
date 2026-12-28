#!/bin/sh
# Asks the real model the questions in tests/evaluation, with the keys from .env. This costs money, except with
# --dry-run. Uses a throwaway database, because the worker of a running application would take the questions.
cd "$(dirname "$0")/../.." || exit 1
[ -f .env ] || { echo "There is no .env. Run: pnpm setup:env"; exit 1; }
dc="docker compose --env-file .env -p saas-evaluate-ai -f infra/compose/compose.yaml -f infra/compose/compose.test.yaml"
$dc build --quiet ai-test || exit 1
$dc run --rm --quiet-pull ai-test python -m tests.evaluation "$@"; code=$?
$dc down -v --remove-orphans >/dev/null 2>&1
exit $code
