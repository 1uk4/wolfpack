# 0061. The static console is a second Next project in `apps/console/static-shell`

Status: accepted (work-wolfpack-V8eKelA, feature F16 task 6). Update (work-wolfpack-TW0pP43): the console ESLint is gone; oxlint loads the `eslint-rules/` rules as JS plugins from the root `.oxlintrc.json`. Builds on 13-console.md §2.

## Decision

1. `output: "export"` rejects `app/api` and `proxy.ts`, which the old console keeps until F17. So the export is its own Next project: `apps/console/static-shell/` holds its `next.config.ts`, `tsconfig.json`, `postcss.config.mjs` and a one-page `app/`. The old `app/`, `next.config.ts` and standalone build are untouched.
2. Build: `pnpm --filter @wolfpack/console build:static`, which runs `pnpm --filter "@wolfpack/console^..." build && next build static-shell` (the workspace dependencies are built first). Output: `apps/console/static-shell/out/` (`index.html` and `_next/`). It is gitignored.
3. The new code lives in `apps/console/src/shared/` and `apps/console/src/systems/<name>/{model,api,views,index.ts}`, outside the entry folder. The entry imports it by relative path. The old layering lint (`components/` and `app/` may import only the core and server barrels) never sees it.
4. `turbopack.root` is the repo root. The pnpm store is there, and with the console folder as root Turbopack cannot resolve `next`.
5. Eleven manifests: workspace, work, pack, thread, memory, knowledge, usage, graph, activity, settings, updates. Required: pack, thread, work, settings (13 §2) and **updates**, which 13 does not classify. It is a banner plus a Pack sub-page, so it cannot be switched off. Revisit if the owner wants otherwise.
6. The lint rule `console-a11y/no-cross-system-import` (eslint-rules/) covers `src/systems/**`: own folder and `src/shared/` only; the `@/` alias and relative paths are resolved. The entry folder may import systems.
7. `src/shared/shell/route-seam.ts` is the seam for task 5's hash router. Until then it reads the path part of `location.hash`.

## Consequences

- Two Next configs until F18. F17 retires the old one and may move the entry up to `app/`.
- Framing headers are not set by the export; the host (hub, task 9) sets them.
