# @wolfpack/prompts

The read-only prompt catalog: every prompt a wolf cannot override, with where it lives, who uses it and (for pipeline prompts) the output contract its reply is parsed against. Also the zod-contract renderer and the pure text builders (`childInstructions`, `describeChange`) the catalog shows.

## Place in the layers

Above `memory`, below the daemons (`PACKAGE_LAYERS` in `scripts/check-imports.mjs`). It may import `agents`, `engine` and `memory`; never `harness`, `hubd` or `workerd`. Rules: `packages/agents/standards/code-layout.md`.

## Entry points

`.` (the barrel) and `./*` (any built file).
