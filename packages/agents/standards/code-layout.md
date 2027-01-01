# Code layout standard

Applies to the whole repo, whoever edits it. CI checks it, and each check blocks the merge: `pnpm check:layout`, `pnpm check:names`, `pnpm check:packages`, `pnpm check:tests`, `pnpm check:sizes`, `pnpm check:imports`, `pnpm check:shims` (re-export shims), `pnpm check:rules` (the rules in `packages/lint-rules` still work; they run in `pnpm lint`), `pnpm check:knip` (unused files, exports, dependencies; config in `knip.jsonc`) and `pnpm typecheck:extensions`. Run them locally with those commands; each exits 1 on a violation.
Goal: a reader finds code by topic, no file is a god file, and nothing is exported or kept without a user.

## Where a rule goes
Use the first that fits:
1. a type;
2. a lint rule: one file is enough to judge it;
3. a repo check: it needs several files;
4. a test: it is about behaviour;
5. review: it takes judgement.

How to add a lint rule or a repo check: `packages/lint-rules/README.md`.

## Repo layout (`pnpm check:layout`)
- `apps/` holds runnable end-user apps (console, desktop); everything else is in `packages/`.
- Top-level dirs are fixed: apps, packages, deploy, docs, scripts, brand, licenses, .github, plus dotdirs. No `extensions/` or `infra/`.
- One `deploy/` folder holds deploy files and proofs.
- `scripts/` is small glue, CI checks and release scripts: 150 lines at most (release and CI scripts are allowlisted in `check-layout.mjs` with a reason). No `runtime-*`, `dev-stack*`, `stack*`, `gen-*`, except the shims `stack`, `runtime-preview`, allowed until the next stable release.
- Decisions live only in `docs/architecture/decisions`, numbered with unique 4 digits.

## Names (`pnpm check:names`)
- File and folder names are kebab-case. Exempt: README*, AGENTS.md, CLAUDE.md, LICENSE*, NOTICE, CHANGELOG*, CODE_OF_CONDUCT.md, CONTRIBUTING.md, SECURITY.md, RUNBOOK.md, Dockerfile*, systemd `name@.service`, dunder dirs, `__fixtures__`, dotfiles, `.github/`, `licenses/*.txt`, macOS tray template icons, the Apple icon bundle.

## Package manifests (`pnpm check:packages`)
- Every `packages/*` and `apps/*` has a `package.json` with an `@wolfpack/` name, `license` (value not checked; exemptions are listed in the script with a reason), `private`, `type`, `engines`, `exports` (apps exempt) and a `README.md`.

## Tests (`pnpm check:tests`)
- A test sits next to its source: `foo.ts` has `foo.test.ts`.
- A scenario goes after a dash: `foo-retries.test.ts`. No dotted names such as `foo.retries.test.ts`.
- No `tests/`, `test/` or `__tests__/` dirs anywhere; fixtures live only in `__fixtures__/`, never `fixtures/`.

## Files and folders
- Non-test source files in packages/, apps/ and scripts/: 500 lines is the soft limit (CI warns), 1000 the hard limit (CI fails). Split when you next touch a file over 500. Today's oversize files and folders are listed with a reason in `scripts/size-baseline.json`; they may not grow, and new ones are not added.
- Split along existing seams (route families, schema domains), not by line count.
- A folder holds at most about 25 source files; tests next to them don't count. Group by topic (`work/`, `auth/`), never `misc/` or `utils/` dumps.

## Packages
- Every package has a README: what it is, its public entry points, what it may import.
- Layers import downward only. Package order, lowest first:
  work, usage, agents, gateway; protocol; kb-core, client, workspaces; engine; kb-store; kb-read; kb-curate; memory; the daemons hubd, harness (wolfd), workerd as peers that never import each other; cli; devtools.
- Inside a daemon (wolfd, hubd): core, then the server router, then threads/subagents/cards/focus, then ports, then adapters. A lower layer never imports a higher one.
- protocol is the wire contract only; client is the only SDK over it.
- A cycle is a bug: move the shared piece down, don't import up.

## Exports
- Export only what another file uses. knip enforces it.
- Never export a symbol just so a test can reach it; test through the public seam.
- A package's `index.ts` lists its public API, nothing more.

## Dead code
- Delete it. No commented-out code, no unused files, params or dependencies "for later". Git keeps history.

## Lint and format (`pnpm lint`, `pnpm format:check`)
- oxlint and oxfmt are the repo's lint and format tools. CI blocks on `pnpm lint` and `pnpm format:check`; run `pnpm format` before committing.

## Moves and renames
- Use `git mv` so history follows the file.
- A move or rename commit changes no behaviour: imports and paths only.
- A re-export shim is allowed only while another lane still migrates its importers; remove it before the work ends. `pnpm check:shims` fails on any non-test file under `packages/*/src` that only re-exports, except folder `index.ts` barrels and package entry files named in `package.json` "exports".
