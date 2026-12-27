# @wolfpack/agents

The agent definitions and standards shipped with wolfpack: sub-agent profiles, shared prompts and the engineering standards that agents follow. The TypeScript side discovers and loads the profiles and builds the orchestrator and work prompts.

## Place in the layers

Bottom layer of `PACKAGE_LAYERS` (`scripts/check-imports.mjs`, with `work` and `usage`): it imports no other `@wolfpack/*` package. Imported by `harness` and `memory`. Rules: `standards/code-layout.md`.

## Entry points

`.` (`src/index.ts`): profile loading, discovery, orchestrator, prompts and work prompts. No binary.

## Topic folders

- `agents/`: sub-agent profiles (`worker`, `planner`, `reviewer`, `scout`, `researcher`, `investigator`, `visualizer`).
- `standards/`: standards such as `code-layout`, `git`, `design`, `handoff`, `output`, `reading`, `verify-ui`.
- `prompts/`: shared prompt text (`grilling`, `new-work`, `orchestrator-rules`, `to-spec`, `to-tickets`).
- `src/`: loaders and prompt builders.

## Tests

`wolfpack run test -- run packages/agents/src/<file>.test.ts`; `repo-hygiene.integration.test.ts` checks the packaged files. Prompt and standards text is not unit tested.
