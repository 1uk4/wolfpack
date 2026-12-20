# @wolfpack/workspaces

Git workspace handling for wolves: discovering workspaces, creating folders and worktrees, branch health, change snapshots and sweeps, cleanup, install and manifests. It is the only layer-3 package that shells out to git.

## Place in the layers

Same group as `kb-core` and `client`, above `protocol` and below `engine` (`PACKAGE_LAYERS` in `scripts/check-imports.mjs`; `packages/agents/standards/code-layout.md`). It imports `protocol` and `work`. `engine` and `wolfd` import it.

## Entry points

Only `main` (`dist/index.js`); no `exports` map and no bin.

## Topic folders (`src/`)

- `branches/` branch listing, health and stats.
- `changes/` diffs, snapshots, ignore rules and change sweeps.
- `cleanup/` removal of finished worktrees and branches.
- `info/` workspace information.
- Top-level files: `discover`, `folder`, `workspaces`, `install`, `manifest`, `rebuild`, `settings`, `isolation`, `guard`, `workspace-file`, `git`; `temp-repo.ts` is a test helper.

## Testing

`wolfpack run test -- run <files>`, for example `packages/workspaces/src/discover.test.ts`. Integration tests are `*.integration.test.ts` (real temp git repos). No live or eval tests.

## Docs

`docs/architecture/workspace.md`, `work.md`.
