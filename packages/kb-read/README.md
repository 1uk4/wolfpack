# @wolfpack/kb-read

The read side of the KB: matching, search, entry sections, revisions, the knowledge-graph build and read-only client ports. Pure reads: it never writes entries.

## Place in the layers

Layer after `kb-store` in `PACKAGE_LAYERS` (`scripts/check-imports.mjs`). Imports `kb-core`, `kb-store` and `protocol`; imported by `kb-curate`, `memory`, `workerd`, `hubd` and `harness`. Rules: `packages/agents/standards/code-layout.md`.

## Entry points

`.`, `./graph`, `./graph/*`, `./client`, `./client/*`, `./kb-match`, `./kb-search`, `./entry-section`.

## Topic folders

- `src/graph/`: graph build, entry read and types.
- `src/client/`: search, nearest, check, receipts and the read port.
- top-level: `match`/`kb-match` (similarity and match labels), `kb-search`, `kb-direct`, `entry-section`, `mirror`, `revisions`, `usage-window`.

## Tests

`wolfpack run test -- run packages/kb-read/src/<file>.test.ts`. Design: [docs/architecture/knowledge.md](../../docs/architecture/knowledge.md), [docs/architecture/graph-activity.md](../../docs/architecture/graph-activity.md).
