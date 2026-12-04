# 0070: what the new console takes from the old one

Status: accepted (work-wolfpack-UHOB5mx, F17a; owner ruling on provenance 2026-12-03)

## Context

The static console (F16, F17) replaces the old Next server console. Two questions need one answer: which old files go and when, and which old code may the new console carry, given that some of it descends from learnharness (the upstream project this repo was first copied from, commit 060c20cf).

## Decision

### (a) File split

- F16 removed the six modes from the new shell's path. The static shell does not import them.
- F17 deletes `single-mac.ts`, `hub-auth.ts`, `response-cache.ts` and `proxy.ts`. The deletion lands in F17c, after the pages that used them are on the SDK.
- The old console keeps running until F18, which deletes it and its direct-fallback code.

### (b) Provenance rule

The new console carries zero learnharness-derived code. The owner's own later work on the old console is kept.

Method, per old file:

1. Look up the file's class in `docs/provenance/learnharness.md`, "Files per class". Class (c) or unlisted: port the file with only its imports changed.
2. Class (a) or (b): run `git blame -w -M -C -C` on `origin/restructure`. Lines attributed to copy commit 060c20cf are upstream. Then, per block:
   - at least 70% wolfpack lines: port the block and rewrite the upstream lines;
   - at least 70% upstream lines: write it fresh from a behaviour spec, by a writer who never opens the upstream file;
   - mixed: keep the wolfpack lines and rewrite the rest.
3. Tests follow the same rule as the code they cover.

Before merge, the overlap scan must flag nothing: no file in `src/systems`, `src/shared`, the static shell or their tests shares 8 or more significant lines with an (a)/(b) file at base cac546a8. The PR lists the ported, rewritten and mixed files.

The standard is `packages/agents/standards/provenance.md` and the scan is `scripts/provenance-check.mjs`; both arrive through a separate PR. F17b records the same rule in 0090 and 0093.

## Consequences

- Some files are rewritten from a spec rather than copied, which costs time and is accepted.
- The old console stays untouched and running, so nothing here changes it before F18.
