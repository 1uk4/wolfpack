# @wolfpack/engine

The turn engine: runs one model turn for a wolf with its tools, guards, providers and sandbox, and owns the prompts and notices a turn injects. It has no server of its own; `wolfd` drives it.

## Place in the layers

Above `kb-core`, `client` and `workspaces`, below the `kb-*` packages, `memory`, `prompts` and the daemons (`PACKAGE_LAYERS` in `scripts/check-imports.mjs`; `packages/agents/standards/code-layout.md`). It imports `kb-core`, `client`, `protocol`, `usage`, `work`, `workspaces`. `memory`, `prompts` and `wolfd` import it.

## Entry points

`package.json` `exports`: `.`, `./turn`, `./tools`, `./providers`, `./extension`, `./notices`, `./models` (each also as `/*.js`), `./crash-guard` (the daemons' guard against stray rejections), `./dist/golden.js` and `./dist/*.js`. No bin.

## Topic folders (`src/`)

- `turn/` the turn loop, compaction, backup, cards, conversation reader.
- `tools/` built-in tools, read-only tools, fence, change hook, test rules, process tags (`proc-tag.ts`: WOLFPACK_OWNER/CMD tagging, `listTagged`, `killTagged`, `reapOwner`; reaps a bash command's leftovers).
- `providers/` model providers (anthropic, the plug-in provider hook, dropped-call handling).
- `models/` model registry, engine usage and retries, focus verdict, pipeline models.
- `config/` engine config, host lock, tuning, wolf config.
- `guards/` command and worker guards, the daemons' crash guard.
- `sandbox/` sandbox layout, entry resolution, snapshots, work-server process.
- `notices/` context, superseded and injected-text notices.
- `prompts/` engine prompts (memory, work log, work tidy) and golden fixtures.
- `extension/` extension surface.

## Testing

`wolfpack run test -- run <files>`, for example `packages/engine/src/turn/engine.test.ts`. `sandbox/sandbox.integration.test.ts` is the integration test. No live or eval tests.

## Docs

`docs/architecture/thread.md`, `memory.md`, `contract.md`, `wolf-tools.md`; providers: `src/providers/README.md`.
