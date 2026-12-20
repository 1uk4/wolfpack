# Code layout standard

Applies to every package under `packages/`, whoever edits it. CI checks it, and each check blocks the merge: `pnpm check:sizes`, `pnpm check:imports`, `pnpm check:shims` (re-export shims), `pnpm check:knip` (unused files, exports, dependencies; config in `knip.jsonc`) and `pnpm typecheck:extensions`. Run them locally with those commands; each exits 1 on a violation.
Goal: a reader finds code by topic, no file is a god file, and nothing is exported or kept without a user.

## Tests
- A test sits next to its source: `foo.ts` has `foo.test.ts`.
- A scenario goes after a dash: `foo-retries.test.ts`. No dotted names such as `foo.retries.test.ts`.
- No separate `tests/` trees inside packages.

## Files and folders
- Non-test source files: 500 lines is the soft limit (CI warns), 1000 the hard limit (CI fails). Split when you next touch a file over 500.
- Split along existing seams (route families, schema domains), not by line count.
- A folder holds at most about 25 source files; tests next to them don't count. Group by topic (`work/`, `auth/`), never `misc/` or `utils/` dumps.

## Packages
- Every package has a README: what it is, its public entry points, what it may import.
- Layers import downward only. Package order, lowest first:
  work, usage, agents; protocol; kb-core, client, workspaces; engine; kb-store; kb-read; kb-curate; memory; the daemons hubd, harness (wolfd), workerd as peers that never import each other; cli; devtools.
- Inside a daemon (wolfd, hubd): core, then the server router, then threads/subagents/cards/focus, then ports, then adapters. A lower layer never imports a higher one.
- protocol is the wire contract only; client is the only SDK over it.
- A cycle is a bug: move the shared piece down, don't import up.

## Exports
- Export only what another file uses. knip enforces it.
- Never export a symbol just so a test can reach it; test through the public seam.
- A package's `index.ts` lists its public API, nothing more.

## Dead code
- Delete it. No commented-out code, no unused files, params or dependencies "for later". Git keeps history.

## Moves and renames
- Use `git mv` so history follows the file.
- A move or rename commit changes no behaviour: imports and paths only.
- A re-export shim is allowed only while another lane still migrates its importers; remove it before the work ends. `pnpm check:shims` fails on any non-test file under `packages/*/src` that only re-exports, except folder `index.ts` barrels and package entry files named in `package.json` "exports".
