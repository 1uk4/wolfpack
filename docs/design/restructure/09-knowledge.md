# Step 9: Knowledge

**Status:** draft settled. Design only. Nothing here is built.
**Tracking item:** `work-wolfpack-rlm4JsZ`
**Builds in:** F8. See [14-plan.md](14-plan.md).

The KB is the shared, curated store of what the pack knows. In this document "domain" means only a KB store (a folder of entries). Everywhere else the word is "workspace". This step fixes how entries are stored, written, merged, searched and managed.

## 1. Today

**Storage:** files per KB store: an index file, a digest and `entries/<id>.md`. The sections file (`sections/_sections.json`, derived from the ledger) lives in the wolf's den, not in the store folder; the mirror holds entries, versions, registry, digest and INDEX only. Vectors are cached by hash and never synced.

**Write path:**
1. `POST /v1/contributions` validates the contribution, checks for injection and secrets, and sends failures to a `_bad/` folder.
2. The curator drains the lane, one contribution per tick. A sweep tick polls every 60 seconds: intake, embed, place, produce the entry (a model call).
3. It commits through the hub's commit function or an exclusive lock, with replay of a pending commit.

**Merge:** alias, then anchor, then cosine. A merge band gives create, ask (`matchSubject`, then `confirmSubject`) or merge. The sweep takes exactly one contribution per tick and the writer's crash safety rests on that, so two contributions never share a tick.

**Sections:** entries are placed by section centroids, and the sweep splits on landing (shipped: `work-wolfpack-yT2ZIrx`, with membership in `_sections.json` from `work-wolfpack-N4HRh1U`). Split-fat, reorg and rebuild also exist. Rebuild has a preview, then an apply with backups (the curator is paused while it runs).

**Reads:** hub routes (graph, entries, changes feed, manifest, diff). The wolves' mirror is fed by `kb.changed`. `nearest` is lexical over the index file. Embeddings come from Ollama or ONNX.

### The write hazard

- Rebuild runs under the exclusive lock with the curator paused. Reorg and split-fat are not under the lease.
- The hub itself is already queued: `hubd` never calls reorg or split-fat, and `hubd kb-retire` goes through `POST /v1/kb/commits`. The hazard is on the wolf side: the CLI and four librarian tools in the wolf extension (`kb_sweep_start`, `kb_reorg`, `kb_retire`, `kb_split_fat`) write the KB outside the queue, and their revisions arrive late (a 3 s poll scan rebuilds the manifest).
- **Fix:** the four librarian write tools are removed (owner decision 2026-12-01), and the CLI writers go through the queue. The owner management routes (section 11) and the curator remain.

### Other problems

- Thresholds are unseen.
- Two search paths can disagree (hub search with vectors, mirror lexical). Section 8 accepts that for the offline fallback.
- Rebuilds are heavy.
- The management audit is not real yet (section 11).

## 2. The library split

`@wolfpack/kb` has three parts:
- **store:** the writer queue is the only write path. Today it admits only `entries/*.md`, the registry, the digest and INDEX. F8 widens the allowed paths to the sections file (`_sections.json`), the ledger and `versions/`, so management writes can go through it.
- **curate:** intake, place, merge, produce.
- **read:** graph, entries, changes, manifest, search.

## 3. Entry model

```yaml
id:
title:
summary:
body:
workspace:
sources: []
status: live | retired
contentHash:
```

There is no `section` field: `_sections.json` stays the only source of section membership (owner decision 2026-12-01; shipped in `work-wolfpack-N4HRh1U`). Today's entry schema still has a required `section`, `domain` instead of `workspace`, and anchor and group fields; F8 aligns it. `status` and retired storage are new in F8.

## 4. Fit with the planned KB work

- `work-wolfpack-N4HRh1U`: a section is a label, and entries are flat files.
- `work-wolfpack-yT2ZIrx`: entries are placed and split on write, and rebuild becomes an owner-only repair.

Both are shipped (sweep placement and landing splits, `_sections.json` membership), so they are not F8 fold-ins; F8 follows the shipped design.

## 5. Write path from a Contribution

1. The contribution must come from a wolf with a role in its workspace. Today the route checks the wolf against the token's host, not a role; where the role check runs (route or curator intake) is decided in F8 with F1b's role table.
2. The curator processes it.
3. The store commits it through the writer queue and emits `kb.changed`.

Two clients feed this path: the memory distill and graduation path (through `tryEmitDelta`, a file inbox), and the crawl client (`memory/src/crawl/hub.ts`, which posts to `/v1/contributions` and reads receipts). Both move onto `KbPort.submit` in F9b (step 8).
4. A receipt goes back, and Memory retires the topic (step 8).

## 6. Settings

Each setting is shown with live numbers. `GET /v1/kb/curation/plan` (new in F8) shows the next sweep and its cost. The settings routes and `knowledge.enabled` are also new in F8; today only `curator.enabled` exists.

| Setting | Default |
|---|---|
| curator.enabled | on (off today unless set; see the deploy note) |
| curator models | per the model table |
| merge.low | 0.69 |
| merge.high | 0.90 |
| merge.margin | 0.03 |
| merge.nearMiss | 0.80 |
| merge.candidates | 3 |
| merge.sizeLimit | today's size guard |
| sections.splitAt | today's split rules (not one number: oversized threshold 6000, divisor 7500, at most 8 shards, plus section rules) |
| rebuild.auto | off |
| knowledge.enabled | on |

The merge numbers come from today's tuning. The band decides about 74% of labelled cases with no model call.

**Curator on by default.** This is an owner exception to "every auto option is off by default". **Deploy note:** the hub curator is off today unless `curator.enabled` is set, so this default is a behaviour change for any hub that never set it. The deploy must set it explicitly or announce the flip. There is a settings toggle for the KB.

## 7. Within-batch merge

There is no `merge.withinBatch` setting. The sweep keeps one contribution per tick (owner decision 2026-12-01). The hazard it was meant to cure does not exist: vectors are reloaded each tick, so two contributions never share a vector load. A multi-item tick would need a new per-item commit boundary and would undo the crash-safety rule the curator relies on, so it is not built.

## 8. Search

- `POST /v1/kb/search` on the hub is the first choice (new in F8; today only `POST /v1/kb/match` exists, for the release review, and it stays).
- The mirror's lexical search is the fallback when the hub cannot be reached. It is TF-IDF over INDEX with no vectors, so the two can rank differently; that is accepted.
- `nearest`, the hint Memory's distill uses through `KbPort.nearest`, is this same search: `POST /v1/kb/search` on the hub, with the mirror's lexical search as the offline fallback. The owner settled this.

## 9. The mirror

- Fed by the changes feed on `kb.changed`.
- On `reset`, it uses the manifest diff to catch up.
- No vectors.

## 10. All-local

The same routes run. Embeddings use ONNX.

## 11. The KB as a system

**`knowledge.enabled`** is on by default. The KB is a core system, shaped like a plugin behind Memory's `KbPort` and the contribution contract. It can become a first-party plugin once the plugin system exists. With it off, topics stay on the machine.

**Owner-only management.**
- `kb entry retire|move|delete` and `kb section ...` need the owner token.
- Each shows a preview first, then writes a ledger event with the actor, a reason and a restorable revision.
- The direct-write tools are removed: the four librarian write tools (`kb_retire`, `kb_reorg`, `kb_split_fat`, `kb_sweep_start`) exist today and are removed in F8 (owner decision 2026-12-01). Removal touches the wolf extension, the prompt text and its test, and the telegram and wolfd run references. The read tools stay.

**The audit is new work.** Today `changes.jsonl` has revision, time, path, operation and hash only: no actor, no reason and no restore. Restore points exist only for rebuilds. Needed:
- an actor and a reason on every management event;
- restore of a single entry from `versions/` (every update already snapshots the old entry there and the list and read functions exist; only the restore verb is missing).
- widening the writer queue's allowed paths (section 2).

**Retire** already exists and is not destructive. It moves the file to `versions/`, writes an `entry_retired` ledger event with a reason, and refuses anchored entries unless forced. Today it is reachable from the CLI, the operator `hubd kb-retire` and the wolf tool `kb_retire` (removed in F8). There is no owner route, so it is new. Likewise only `POST /v1/kb/sections/remove` (operator, with a dry run) exists today; `kb entry` and `kb section` verbs are new.

**Retired entries are kept forever.** A retired entry is hidden but still searchable, like archived work. There is no automatic purge. Retired-but-searchable storage is new in F8: today retire moves the file to `versions/`, out of `entries/` and INDEX, where neither the lexical search nor the mirror sees it, so F8 adds an indexed place for retired entries. Purge is a separate manual owner action, with a preview. (Visibility first: no default hides or deletes.)

## 12. Decisions

Settled by the owner on 2026-11-30:
1. Search goes to the hub first, and falls back to the mirror when offline.
2. The curator is on by default everywhere, with a settings toggle.
3. `merge.withinBatch` is on. (Superseded 2026-12-01: dropped, see section 7.)
4. The KB is a core system with `knowledge.enabled` (on), plugin-shaped.
5. Retired entries are kept forever. Purge is manual.
6. Management is owner-only, with an audit (new work).
7. All KB writes go through the store's writer queue.
8. The settings defaults are today's tuning values.
9. `nearest` is the hub KB search, with the mirror as the offline fallback (section 8).

## Verified against code

Date: 2026-12-01. Report: `verify/09.md`. Fold-in: work-wolfpack-RdH8wNG.

What changed in this fold-in:
- Section 1 corrected: one contribution per tick, so "vectors load once per tick" is no longer a problem. `merge.withinBatch` is dropped (owner answer), with the reason in section 7.
- The write hazard is restated: the hub path is already queued; the gap is the wolf-side tools and CLI. The four librarian write tools are removed in F8 (owner answer), and the queue's allowed paths widen (sections file, ledger, `versions/`) so decision 7 holds.
- Entries carry no `section` (owner answer); `_sections.json` is the only source. Both fold-in items are marked shipped.
- Marked new in F8: `POST /v1/kb/search` (`match` stays), the plan and settings routes, `knowledge.enabled`, owner management routes with actor and reason, the restore verb, retired-but-searchable storage. The curator is off by default today, so a deploy note is added. The crawl contributions path is added to section 5.
- Builds-in lines updated to split features.

Open for the build:
- Where the role check of section 5 runs (route or curator intake), and what happens to a contribution from a wolf that lost its role before the sweep (F8, F1b).
- What a receipt carries back (create, merge or reject), so "Memory retires the topic" does not close on a rejection (F8, F9b).
- What graduation does when `knowledge.enabled` is off (F8, F9d).
- How a store maps to workspaces, since the entry has `domain` today (F8, F6).
- Whether the all-local machine runs the curator (and embeds) or has no curation (F8).

## 13. Unread

Check these at build time:
- the reorg and split-fat bodies beyond the constants and headers;
- the rest of the hub's KB commit code and `.sweep-lease`.

The mirror sync, `kb_access` (a prompt section, not a tool), the section tree, the commit queue and the sweep thresholds were read in the verify step.
