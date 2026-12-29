# Console: working notes for agents

`apps/console` is the Wolfpack Console UI. The repo-root `AGENTS.md` holds the standards (tests, git, UI checks); this file only covers what is specific to the console.

- Layout: `src/shared` (cross-cutting code), `src/systems/<name>` (feature areas), `static-shell/` (the only Next app, a static export), `scripts/` (test runner, UI guard, 390px smoke), the console's lint rules are in `packages/lint-rules/src/console/`, tests sit next to their sources (`*.test.ts(x)`, fixtures in `__fixtures__/`, shared helpers in `src/testing/`).
- A system imports only its own folder and `src/shared`; lint enforces it. Architecture notes: `docs/architecture/console.md`.
- Visible UI changes follow the UI check standard: look at them in a browser at desktop and 390px width before you report done.
- Run console tests only as `wolfpack run test -- run apps/console/src/<file>`; never the whole suite, never `tsx --test` directly.
- Typecheck: `node scripts/turbo.mjs run typecheck --filter=@wolfpack/console`. Lint and format: `pnpm lint`, `pnpm format` from the repo root.
- Design decisions are the owner's. When naming, behaviour, defaults or scope are unclear, ask with the `ask` tool instead of guessing.
