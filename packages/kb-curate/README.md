# @wolfpack/kb-curate

The curate side of the KB: the librarian pipeline that intakes contributions, sweeps, places and rebuilds the section tree, and the `wolfpack-kb` CLI.

## Place in the layers

Top of the KB stack: `kb-core` <- `kb-store` <- `kb-read` <- `kb-curate` (`PACKAGE_LAYERS` in `scripts/check-imports.mjs`). It imports `kb-core`, `kb-store`, `client`, `engine`, `protocol` and `work`; `kb-read` is a dev dependency only. Storage is reached through `@wolfpack/kb-store/store`. Imported by `memory`, `workerd`, `hubd` and `harness`.

## Entry points

`.` and `./librarian` (the librarian), `./librarian/intake`, `./hub-client`, `./hub-kb`, `./sweep-runner/sweep-host`, `./sweep-runner/sweep-worker`. Binary: `wolfpack-kb` (`src/cli.ts`, body in `src/cli-main.ts`).

## Topic folders

- `src/librarian/`: `intake`, `sweep`, `tree`, `reorg`, `rebuild`, `produce`, `state`.
- `src/sweep-runner/`: sweep host and worker processes, memory events.
- top-level: `hub-client`, `hub-kb`, `cli`.
- `src/__fixtures__/`, `scripts/kb-health.mjs`: fixtures and a health script.

## Tests

`wolfpack run test -- run packages/kb-curate/src/librarian/<file>.test.ts`. `*.integration.test.ts` files start real processes or build trees on disk. Design: [docs/architecture/knowledge.md](../../docs/architecture/knowledge.md).
