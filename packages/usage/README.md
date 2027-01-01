# @wolfpack/usage

Token and cost accounting: reading engine and session logs, price tables, estimates, aggregation and summaries, the usage log, and the poster that sends usage to the hub.

## Place in the layers

Bottom layer of `PACKAGE_LAYERS` (`scripts/check-imports.mjs`, with `work` and `agents`): it imports no other `@wolfpack/*` package. Imported by `engine`, `harness`, `hubd`, `workerd` and `cli`. Rules: `packages/agents/standards/code-layout.md`.

## Entry points

`.` (`src/index.ts`) only; there is no binary.

## Topic folders

The package is flat, grouped by file prefix:

- `read-*`, `ingest`, `ingester`, `collect`: reading usage from engine and session logs.
- `price-table`, `pricing`, `prices/`, `estimate`: prices and cost estimates.
- `aggregate`, `summary`, `context*`, `ledger`, `ledger-index` (ingest's in-memory ids), `usage-log`, `stamp`, `thread-map`: summaries and the ledger.
- `usage-poster`: delivery to the hub.

## Tests

`wolfpack run test -- run packages/usage/src/<file>.test.ts`. Design: [docs/architecture/usage.md](../../docs/architecture/usage.md).
