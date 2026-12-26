# @wolfpack/kb-store

The on-disk side of the KB: entries, sections, ledger, history, locks, receipts and sync, plus shared id/event/mirror helpers and the work store. Writes go through here only.

## Place in the layers

Between `engine` and `kb-read` in `PACKAGE_LAYERS` (`scripts/check-imports.mjs`). It imports `kb-core`, `client`, `protocol`, `work` and `engine`. Imported by `kb-read`, `kb-curate`, `memory`, `workerd`, `hubd` and `harness`. Rules: `packages/agents/standards/code-layout.md`.

## Entry points

`.`, `./store`, `./sync`, `./shared`, `./client`.

## Topic folders

- `src/store/`: entries, sections, ledger, history, intents, locks, rebuild commit, retired entries, versions, registry.
- `src/sync/`: KB sync (`kb-sync.ts`).
- `src/shared/`: ids, events, receipts, last-sweep, mirror guard.
- `src/client/`: hub-facing work store and work ops, delta emit.

## Tests

`wolfpack run test -- run packages/kb-store/src/store/<file>.test.ts`. Lock tests are `*.integration.test.ts`. Design: [docs/architecture/knowledge.md](../../docs/architecture/knowledge.md).
