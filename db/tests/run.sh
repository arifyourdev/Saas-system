#!/bin/bash
# Runs every database test. Prints "ok" or "not ok" per check and fails if any check, or any script, fails.
set -uo pipefail
cd "$(dirname "$0")" || exit 1
log=$(mktemp)
q() { psql -X -q -At -v ON_ERROR_STOP=1 "$@" 2>&1; }

run() {
  echo "# $1" | tee -a "$log"
  q -f "$1" | grep -v '^$' | tee -a "$log"
  [ "${PIPESTATUS[0]}" -eq 0 ] || echo "not ok - $1 stopped with an error" | tee -a "$log"
}

run 000_helpers.sql
run 001_fixture.sql
for f in 0[1-9]*.sql; do run "$f"; done
for f in 1*.sh; do echo "# $f" | tee -a "$log"; bash "$f" 2>&1 | tee -a "$log"; done
for f in 2*.sql; do run "$f"; done

pass=$(grep -c '^ok' "$log"); fail=$(grep -c '^not ok' "$log")
echo "---"; echo "$pass passed, $fail failed"
[ "$fail" -gt 0 ] && grep '^not ok' "$log"
[ "$fail" -eq 0 ] && [ "$pass" -gt 0 ]
