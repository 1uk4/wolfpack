# @wolfpack/work

Pure work-item rules and shapes shared by every wolfpack component: item ids, stages and phases, roles, validation rules, the work log, and ship/graduation policy. It does no network or hub I/O; the hub API lives in `hubd` and the client SDK.

## Place in the layers

Bottom layer of `PACKAGE_LAYERS` (`scripts/check-imports.mjs`, group with `usage` and `agents`): it imports no other `@wolfpack/*` package. Almost every other package imports it. Rules: `packages/agents/standards/code-layout.md`.

## Entry points

- `.` (`src/index.ts`): the browser-safe API.
- `./node`: helpers that use the filesystem.
- `./dist/*`: direct file access for a few consumers.

## Topic folders

- `src/record/`: record clipping and record sources.
- `src/ship/`: ship policy, graduation holders and the file-observation step.
- `src/links/`: work links (`partOf`, `dependsOn`).
- `src/copy/`: local work copies.
- top-level files: `phase`, `roles`, `rules`, `shape`, `work-id`, `work-log`, `work-tidy`, `types`.

## Tests

`wolfpack run test -- run packages/work/src/<file>.test.ts`. Design: [docs/architecture/work.md](../../docs/architecture/work.md), [docs/architecture/work-hub.md](../../docs/architecture/work-hub.md).
