#!/bin/sh
# Reads new migrations for statements that stop people from working, or that break the version which is still in service
# while they run. The rules are in docs/delivery/README.md. Started by scripts/scan.sh, in a container that has squawk.
cd "$(dirname "$0")/migrations" || exit 1
# The role that runs migrations never waits long for a lock. Not every number has to be a large one. And `IF NOT EXISTS`
# would take an index that was only half built for a finished one.
without=require-lock-timeout,require-statement-timeout,prefer-bigint-over-int,prefer-bigint-over-smallint,prefer-robust-stmts

result=0
for file in *.sql; do
  case $file in 2026*) continue ;; esac # nothing was in service yet
  transaction=--assume-in-transaction
  ! grep -q '^-- migrate:up transaction:false' "$file" || transaction=--no-assume-in-transaction
  # The way down is for development only.
  sed '/^-- migrate:down/,$d' "$file" |
    squawk --pg-version 18.0 $transaction --exclude $without --stdin-filepath "db/migrations/$file" || result=1
done
exit $result
