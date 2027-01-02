#!/usr/bin/env bash
# Console test runner: tsx --test over the given files (default: every src and scripts **/*.test.{ts,tsx}), 120 s per file.
# Agents: do not run this directly. Use `wolfpack run test -- run apps/console/src/<file>` (shared queue, one file at a time).
# CI runs the whole suite through `pnpm --filter @wolfpack/console test`.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ -x ./node_modules/.bin/tsx ]; then
  TSX=./node_modules/.bin/tsx
elif command -v tsx >/dev/null 2>&1; then
  TSX=$(command -v tsx)
else
  echo "test.sh: tsx not found (looked in apps/console/node_modules/.bin and PATH). Run pnpm install." >&2
  exit 127
fi
if [ "$#" -eq 0 ]; then
  # tests sit next to their sources, so collect recursively.
  set -- $(find src scripts -type f \( -name '*.test.ts' -o -name '*.test.tsx' \) | sort)
  # CONSOLE_TEST_SHARD=N/M (CI) runs only shard N of M (split by time); unset runs everything.
  if [ -n "${CONSOLE_TEST_SHARD:-}" ]; then
    if ! shard=$(node scripts/shard-files.mjs "$CONSOLE_TEST_SHARD" "$@") || [ -z "$shard" ]; then
      echo "test.sh: shard $CONSOLE_TEST_SHARD: the split failed or gave no files" >&2
      exit 1
    fi
    set -- $shard
  fi
fi
REPORTERS=()
if [ -n "${CONSOLE_TEST_TIMINGS:-}" ]; then
  # CI: keep the readable spec output, then list the slowest files.
  REPORTERS=(--test-reporter=spec --test-reporter-destination=stdout --test-reporter=./scripts/slowest-reporter.mjs --test-reporter-destination=stdout)
fi
# Per-file limit; keep the default equal to CONSOLE_FILE_TIMEOUT_MS in packages/devtools/src/test-runner.ts.
NODE_ENV=test exec "$TSX" --test --test-force-exit --test-timeout="${CONSOLE_TEST_TIMEOUT_MS:-120000}" ${REPORTERS[@]+"${REPORTERS[@]}"} "$@"
