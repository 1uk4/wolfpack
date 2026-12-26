# @wolfpack/memory-extension

The wolf-side extension for memory and work. It runs inside `wolfd` and connects a wolf's turns to the memory pipeline in `@wolfpack/memory`: observer, consolidator, task tools and den management.

## How it loads

`wolfd` loads it as a pi-durable extension (`pi-durable.extensions` in `package.json` points at `durable.ts`). It is on by default through the `memory` key in `wolf.yaml`. `wolfpack` bundles it to `<den>/extensions/wolfpack-memory/index.js`, with `../agents/prompts` copied alongside.

## Key files

- `durable.ts`: the entry point. Combines the three parts below and reads the `memory:` block of `wolf.yaml`.
- `unified.ts`: observation and consolidation hooks.
- `unified-tasks.ts`: the task and work-item tools a wolf calls.
- `unified-crawl.ts`: the history crawl.
- `graduation.ts`, `ship-checklist.ts`: finishing work and promoting it to the KB.
- `work-client.ts`, `work-copy.ts`: talking to the Work API and the local copy.
- `wolf-home.ts`: where the wolf's den lives.

The pipeline logic itself is in `packages/memory`; keep this package thin.

## Layout rules

Imports follow `PACKAGE_LAYERS` in `scripts/check-imports.mjs`. Rules: `packages/agents/standards/code-layout.md`. Tests run with `wolfpack run test -- related <files>`; integration tests are `*.integration.test.ts`.
