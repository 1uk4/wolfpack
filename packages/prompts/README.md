# @wolfpack/prompts

The read-only prompt catalog: every prompt a wolf cannot override, with where it lives, who uses it and (for pipeline prompts) the output contract its reply is parsed against. Also the zod-contract renderer and the pure text builders (`childInstructions`, `describeChange`) the catalog shows.

## Place in the layers

Above `memory`, below the daemons (`PACKAGE_LAYERS` in `scripts/check-imports.mjs`). It may import `agents`, `engine` and `memory`; never `hubd`, `wolfd` or `workerd`. Rules: `packages/agents/standards/code-layout.md`.

## Entry points

`.` (the barrel) and `./*` (any built file).

## Topic files (`src/`)

- `prompt-catalog.ts` the catalog (`readOnlyCatalog`, `MEMORY_PROMPT_CONTRACTS`).
- `zod-contract.ts` renders a zod schema as a prompt contract.
- `delivery-text.ts` `childInstructions`, `describeChange`.

## Testing

`wolfpack run test -- run packages/prompts/src/prompt-catalog.test.ts packages/prompts/src/zod-contract.test.ts`. No integration, live or eval tests.

## Docs

`docs/architecture/memory.md`, `instructions.md`.
