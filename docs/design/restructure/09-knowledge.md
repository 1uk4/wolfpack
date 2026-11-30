# Step 9: Knowledge

**Status:** draft settled. Design only. Nothing here is built.
**Tracking item:** `work-wolfpack-rlm4JsZ`

The KB is the shared, curated store of what the pack knows. In this document "domain" means only a KB store (a folder of entries). Everywhere else the word is "workspace". This step fixes how entries are stored, written, merged, searched and managed.

## 1. Today

**Storage:** files per KB store: an index file, a digest, `entries/<id>.md` and a sections file. Vectors are cached by hash and never synced.

**Write path:**
1. `POST /v1/contributions` validates the contribution, checks for injection and secrets, and sends failures to a `_bad/` folder.
2. The curator drains the lane. A sweep tick polls every 60 seconds: intake, embed, place, produce the entry (a model call).
3. It commits through the hub's commit function or an exclusive lock, with replay of a pending commit.

**Merge:** alias, then anchor, then cosine. A merge band gives create, ask (`matchSubject`, then `confirmSubject`) or merge. Vectors load once per tick, so two contributions in one tick cannot merge with each other.

**Sections:** entries are placed by section centroids, then split-fat, reorg and rebuild run. Rebuild has a preview, then an apply with backups.

**Reads:** hub routes (graph, entries, changes feed, manifest, diff). The wolves' mirror is fed by `kb.changed`. `nearest` is lexical over the index file. Embeddings come from Ollama or ONNX.

### The write hazard

- The sweep, reorg and rebuild share one lock, so they are safe between themselves.
- Reorg, split-fat and retire write the KB outside the hub's revision write queue. Their revisions arrive late: a poll scan rebuilds the manifest.
- **Fix:** all writes go through the store's queue.

### Other problems

- Thresholds are unseen.
- Vectors load once per tick.
- Two search paths can disagree.
- Rebuilds are heavy.
- The management audit is not real yet (section 11).

## 2. The library split

`@wolfpack/kb` has three parts:
- **store:** the writer queue is the only write path.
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
section:            # optional
status: live | retired
contentHash:
```

## 4. Fit with the planned KB work

- `work-wolfpack-N4HRh1U`: a section is a label, and entries are flat files.
- `work-wolfpack-yT2ZIrx`: entries are placed and split on write, and rebuild becomes an owner-only repair.

Their texts were not read for this step. Check the fit at build time.

## 5. Write path from a Contribution

1. The contribution must come from a wolf with a role in its workspace.
2. The curator processes it.
3. The store commits it through the writer queue and emits `kb.changed`.
4. A receipt goes back, and Memory retires the topic (step 8).

## 6. Settings

Each setting is shown with live numbers. `GET /v1/kb/curation/plan` shows the next sweep and its cost.

| Setting | Default |
|---|---|
| curator.enabled | on |
| curator models | per the model table |
| merge.low | 0.69 |
| merge.high | 0.90 |
| merge.margin | 0.03 |
| merge.nearMiss | 0.80 |
| merge.candidates | 3 |
| merge.sizeLimit | today's size guard |
| merge.withinBatch | on |
| sections.splitAt | today's split size |
| rebuild.auto | off |
| knowledge.enabled | on |

The merge numbers come from today's tuning. The band decides about 74% of labelled cases with no model call.

**Curator on by default.** This is an owner exception to "every auto option is off by default", because it matches today's behaviour. There is a settings toggle for the KB.

## 7. Within-batch merge

`merge.withinBatch` is on. Vectors refresh after each write, so two contributions in one sweep can merge with each other, and the result is the same whatever the timing. This is a code change: today the vectors load once per tick.

## 8. Search

- `POST /v1/kb/search` on the hub is the first choice.
- The mirror's lexical search is the fallback when the hub cannot be reached.
- Open: step 8 left it to this step whether `nearest` (the hint used by Memory's distill) stays on the machine's mirror or becomes a hub route. The source for this step does not decide it. The natural fit is the same rule as search (hub first, mirror when offline), but the owner has not confirmed that.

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
- The direct-write tools are removed.

**The audit is new work.** Today `changes.jsonl` has revision, time, path, operation and hash only: no actor, no reason and no restore. Restore points exist only for rebuilds. Needed:
- an actor and a reason on every management event;
- restore of a single entry from `versions/`.

**Retire** already exists and is not destructive. It moves the file to `versions/`, writes an `entry_retired` ledger event with a reason, and refuses anchored entries unless forced. It is a CLI function only, so the owner route is new.

**Retired entries are kept forever.** A retired entry is hidden but still searchable, like archived work. There is no automatic purge. Purge is a separate manual owner action, with a preview. (Visibility first: no default hides or deletes.)

## 12. Decisions

Settled by the owner on 2026-11-30:
1. Search goes to the hub first, and falls back to the mirror when offline.
2. The curator is on by default everywhere, with a settings toggle.
3. `merge.withinBatch` is on.
4. The KB is a core system with `knowledge.enabled` (on), plugin-shaped.
5. Retired entries are kept forever. Purge is manual.
6. Management is owner-only, with an audit (new work).
7. All KB writes go through the store's writer queue.
8. The settings defaults are today's tuning values.

Still open: where `nearest` runs (section 8).

## 13. Unread

Check these at build time:
- the mirror sync code and `kb_access` (not under `packages/`);
- the section-tree code;
- the body of the hub's KB commit code;
- the reorg and split-fat code beyond the lines named above;
- the texts of `work-wolfpack-yT2ZIrx` and `work-wolfpack-N4HRh1U`;
- the sweep thresholds beyond the tuning file.
