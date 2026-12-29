# @wolfpack/memory

The memory pipeline for wolves: observing conversations, the observation pool, consolidation into den topics, promotion of contributions to the KB, work-item memory (binding, record, graduation), the event ledger and the history crawl.

## Place in the layers

Between `kb-curate` and the daemons in `PACKAGE_LAYERS` (`scripts/check-imports.mjs`). It imports `agents`, `client`, `engine`, `kb-core`, `kb-store`, `kb-read`, `kb-curate`, `protocol` and `work`. Imported by `harness`, `hubd` and `cli`. Rules: `packages/agents/standards/code-layout.md`.

## Entry points

`.` and `./consolidation`.

## Topic folders

- `src/observer/`: observation prompts and capture. `src/pool/`: the observation pool.
- `src/consolidation/`: consolidate, promote, orchestrator, prompt templates.
- `src/den/`: den topic layout, index, routing, distill, resend.
- `src/session/`: session memory. `src/read/`: memory and work read views.
- `src/work/`, `src/work-log/`: work binding, record tidy, graduation, stage sync.
- `src/graduation/`, `src/ledger/`: promoted tracking and the event ledger fold.
- `src/crawl/`: the history crawl. `src/kb-port/`: the boundary to the KB. `src/config/`: prompts and config.
- `src/testing/`, `src/__fixtures__/`: test helpers.

## Tests

`wolfpack run test -- run packages/memory/src/<file>.test.ts`. Lint holds the KB and focus-store boundaries ([rules.md](../lint-rules/rules.md)). Design: [docs/architecture/memory.md](../../docs/architecture/memory.md); the crawl spec is `packages/memory/docs/crawl-spec.md`.
