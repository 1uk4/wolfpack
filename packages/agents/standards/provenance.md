# Provenance standard

Applies to every port or rewrite of a console file that came from the learnharness copy (commit `060c20cf`).
Goal: wolfpack's own work is ported as it is; only learnharness text is rewritten.
The class lists live in `docs/provenance/learnharness.md` ("Files per class"). The script reads them at runtime; never copy them out.

## 1. Class lookup
- `node scripts/provenance-check.mjs classes` prints the (a), (b) and (c) lists.
- (c) or not listed: port the file, changing only imports.
- (a) or (b): go to step 2.

## 2. Blame
- `node scripts/provenance-check.mjs blame [--ref origin/restructure] <files...>`
- It runs `git blame -w -M -C -C`: lines from `060c20cf` are upstream, every other line is wolfpack.
- Tests follow the same rule as code: look up and blame the test file too.

## 3. Treat each block
The script tags each function and class member (blocks over 80 lines are split into nested functions) as wolfpack, upstream or mixed (70% threshold). A mixed block lists its upstream line ranges: those are the lines to rewrite.
- wolfpack (≥70% wolfpack lines): port it, and rewrite any upstream lines inside.
- upstream (≥70% upstream lines): write it fresh from a behaviour spec. A planner writes the spec from the old code and its tests. The implementing worker must not open the upstream file.
- mixed: keep the wolfpack lines and rewrite the upstream part, or rewrite the whole block and say so.

## 4. Before merge
- `node scripts/provenance-check.mjs overlap --base cac546a8` must exit 0. It flags any file sharing 8 or more significant lines with an (a) or (b) file at the base. A significant line is trimmed, at least 25 characters, has at least 12 letters or digits, and is not an import.
- Default scan: the new console only (src/systems, src/shared, static-shell, and tests that live in tests/shared or import those). A shared line counts only when blame (`-w -M -C -C` at the base) gives it to `060c20cf` in the old file, so the owner's own lines in a mixed (b) file do not count. The report shows shared total and shared upstream per file. Pass roots to scan other paths. `--json` works on every subcommand.
- The PR body lists the ported, rewritten and mixed files, with the line split for each.
