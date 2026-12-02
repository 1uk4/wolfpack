# 0005. Entry schema: workspace, status, no section, and what stays compatible

Status: accepted (task `work-wolfpack-Cm4Qv38`, feature F8). The number follows 0004; reconcile if another task takes 0005.

## Context

Doc 09 sections 3, 7 and 12 give an entry `id, title, summary, body, workspace, sources, status (live|retired), contentHash`, no
`section` field, and no `merge.withinBatch` setting. Live entries on disk carry `domain:` and may carry a `section:` line. Wolves, the
console mirror and the hub commit check (`kb-commits.ts`, which requires `domain:` to equal the declared domain) still read `domain:`.

## Decision

1. **`workspace` replaces `domain` in the model.** The `Entry` schema reads either name: `domain` fills `workspace` and the other
   way round. With one store per workspace the value is the store's domain name; domain resolution is unchanged (F5 owns it).
2. **Writers mirror `domain:`.** `renderEntry` writes `workspace:`, `domain:` (same value) and `status:`. The mirror stays until no reader
   looks for `domain:` (hub `kb-commits.ts`, memory `den.ts`, embed). Dropping it is a later step.
3. **`status` defaults to `live`** when the line is absent. `retired` is accepted by the schema; retired storage is not built here.
4. **`section` is optional and never written.** `_sections.json` is the only membership source. A legacy `section:` line is
   tolerated on read; readers already prefer the listed section and fall back to the line only for unlisted entries (sections.ts,
   sweep-split, retire, groups, rebuild). The in-memory `Entry.section` is a routing result that `commitEntry` uses to list the entry;
   it is not stored.
5. **Anchor and group fields stay** as the schema carries them today (owner, 2 Dec).
6. **`merge.withinBatch` does not exist in code or settings** (only in the design docs). The sweep keeps one contribution per tick
   (`unseen.slice(0, 1)` in `librarian/sweep.ts`); the writer's crash safety in `hubd/src/curator.ts` depends on it. Pinned by
   `librarian/park.test.ts` (processed 1, remaining 2).

## Consequences

Old files parse unchanged. New files add two frontmatter lines (`workspace`, `status`). The sweep golden was regenerated for those lines only.
