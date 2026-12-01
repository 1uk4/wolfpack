# Step 8: Memory

**Status:** draft settled. Design only. Nothing here is built.
**Tracking item:** `work-wolfpack-rlm4JsZ`
**Builds in:** F9a to F9d (F9b and F9d need F7, F9c needs F13). See [14-plan.md](14-plan.md).

**New in this step (nothing of it exists today):** `POST /v1/kb/search` (F8), `KbPort` (F9b), `GET .../memory/plan` (F9a), the `thread.focus-changed` consumer and the `thread.closed` and `work.graduation-requested` events (F13, F7). Record tidy and filing by focus depend on those events.

See 13-console.md § Hub-optional: contributions go through the machine outbox.

Memory is what a wolf learns while it works: observations, topics, and the knowledge it contributes to the KB. This step fixes where each part runs, how things are filed, what it costs, and how it meets the KB.

The observer, ledger, graduation and memory-actions code have been read against this doc (see the last section). The work-log and work-memory bodies and the rest of the curator sweep are left for build time.

## 1. Today

Stages:
- **Observe:** one model call per chunk (default 5000 tokens) of each assistant message. Subagents are batched or run once on the last message.
- **Consolidate:** trigger `hybrid` by default: a token threshold (default 20000, a `wolf.yaml` setting) plus a 4h timer that drains the pool when it is not empty. It resends the whole topic store, which was 55 to 75% of spend.
- **Work record:** appends in batches of 6 observations or 10 minutes. A fold rewrites the record (cap 4000 characters).
- **Promote to den:** deterministic.
- **Promote pass:** manual, on graduation, or daily (once per UTC day, run after an auto-consolidate).
- **Distill:** 1 to 4 contributions per changed topic.
- **Graduation:** runs on the wolf. It already has a once-per-feature final pass that tidies the Record (`final-pass.ts`).
- **Curator:** runs on the hub.

Problems:
- Cost is invisible. The threshold is configurable (default 20000) but its effect is not shown.
- Consolidation resends the whole store.
- Several triggers (pool threshold, timer tick, HTTP routes, daily pass, retry) write the same topics, serialised only inside one process. The pool file has a cross-process lock; topic files have none.
- Filing depends only on the `work:` stamp.
- The wolf owns graduation.
- One observation pool per wolf, across all workspaces.
- Distill imports KB internals.

## 2. The library and `KbPort`

`@wolfpack/memory` has no KB imports. It takes an injected port:

```
KbPort { nearest, lint, submit }
```

- `nearest` finds close KB entries (a hint only). It is the same search as the KB: `POST /v1/kb/search` on the hub (new in F8; today only `POST /v1/kb/match` exists, for the release review, and it stays), with the mirror's lexical search as the offline fallback (step 9).
- `lint` checks a contribution.
- `submit` sends it to the hub.

`KbPort` is new in F9b. Today distill imports `nearestEntries`, `tryEmitDelta` and `lintKnowledge` from the KB package directly, and the crawl client (`memory/src/crawl/hub.ts`) is a second client of `/v1/contributions`. F9b moves both onto `KbPort.submit`.

Memory never writes KB files, picks sections or merges. The KB side decides all of that.

## 3. Data model and filing

- **Observation** (proposed; today it is `{timestamp, content, tokenCount, domain?, work?, feature?, origin?}` with the timestamp as id): `{id, text, threadId, ts, workspace, work?, source}`.
- **Topic:** today topics sit in `<den>/memory/topics/<id>.md` (plus a separate session topics tier). The three-place layout below is new (F9c); the observation pool stays one per wolf and consolidate files into the three places. Den and pool migration to the new layout is a task in F9c. The session topics tier is left as is until decided.
  Filed under the wolf's den, in one of three places:
  - `den/<workspace>/topics/`
  - `den/pack/topics/` (pack-wide knowledge)
  - `den/inbox/` (no workspace yet)
- **Contribution:** see section 7.

**Filing is by focus** (new in F9c; needs F13 for `thread.focus-changed`; today filing depends only on the `work:` stamp). How the observer learns the focus per message is decided in F13. Each observation is filed by the thread's focus at that moment (`thread.focus-changed`, step 4). Pack-wide material goes to `pack/`. Anything unclear goes to the inbox, because avoiding misfiles matters most.

The inbox is a folder inside the wolf's den, for topics that have no workspace yet. The den stays the wolf's memory. The inbox is only about which workspace a topic is filed under.

## 4. Machine and hub

| Where | What runs |
|---|---|
| Machine | observe, consolidate, topics, den, distill. Transcripts stay on the client and are kept. |
| Hub | contributions, the Record, the curator, graduation approval and delivery. |

## 5. Settings

Each setting is shown with its live size and cost. Auto options are off by default, except what runs today: `observe` is on and `consolidate.trigger` stays `hybrid` (today's 4h timer plus threshold; owner decision 2026-12-01), so behaviour does not change silently. The settings map onto today's `memory.consolidation.*` keys in `wolf.yaml`.

| Setting | Default |
|---|---|
| observe | on |
| consolidate.trigger | hybrid |
| consolidate.threshold | 20000 tokens |
| consolidate.send | changed topics in full, plus an index line for the rest |
| record.mode | append |
| promote.auto | off |
| extract.on-thread-end | off |
| budget | none (the per-wolf budget of step 10 §6, not a second object) |

**Plan preview:** `GET .../memory/plan` (new in F9a; today `GET /v1/wolves/:name/memory` returns only pool count and tokens against the thresholds) returns the next run's tokens and cost, including the size of the index lines.

**Consolidation sends** the changed topics in full, plus a one-line index (id, title, summary) of each untouched topic. This avoids resending the whole store, and still lets the model spot duplicates, because the den can otherwise gain duplicate topics.

## 6. Prompts and thread end

**Prompts are templates.** Today they are engine constants pinned by golden tests, with no edit or reset. They become editable templates, each with a reset (new in F9a). Golden tests keep pinning the defaults.

**Thread end.** When a thread ends:
- the observer is flushed;
- an optional extract pass runs, priced and shown first (off by default);
- `wolfpack memory extract <thread>` can run it later.

`thread.closed` triggers the flush (new event, F13). When an item reaches done, a "promote related topics?" card is raised (new, F9d). It never acts on its own.

## 7. Memory and KB contract

- Memory submits contributions with `POST /v1/contributions`.
- It reads receipts and the hash check, plus `nearest`.
- It never writes KB files, picks sections or merges.
- The Record goes only through `appendRecord`.

**Contribution shape.** Mostly built: `change`, `target`, `anchor`, `baseHash` and `targets` exist today, the hub enforces `baseHash` plus `targets` for updates, and the update body is the diff. Not built: `diff` as a named field, and a typed wire schema (the body is `z.record(z.unknown())` today). Both are F9b.

```yaml
id:
workspace:
topicId:
title:
summary:
body:
contentHash:
from: []            # observation ids
graduation: {...}   # optional, set when it comes from a graduation
change: create | merge | update
target:             # the entry it aims at
anchor:             # where it attaches
# for updates only:
targets: []         # entries touched
baseHash:           # hash of the entry it was written against
diff:               # the proposed change
```

`anchor` is a placement hint the KB may ignore; the KB decides the section. `nearest` is settled (step 9): it is `POST /v1/kb/search` on the hub (new in F8), with the mirror's lexical search as the offline fallback.

## 8. The work-topic rule

A topic tagged `work:` is refused at promote. Work knowledge reaches the KB only through graduation.

## 9. Curator merge findings

The curator merges by similarity, not by guarantee. Its order:
1. Alias: the same topic id updates its entry.
2. Anchor.
3. Cosine score: a high score merges, a middle score asks a model (`matchSubject`), and a near miss runs `confirmSubject`.
4. A size guard.

It can fail to merge when the entry is oversized (the size guard drops an oversized target from the ranking), the embedder is down (the sweep backs off), or the score is low. Two contributions never share a sweep: the sweep takes exactly one contribution per tick and reloads vectors each tick, so a stale-vector merge failure cannot happen today.

`nearestEntries` is lexical TF-IDF over the INDEX file (top 6, needs a mirror). It is only a hint to distill and the curator.

**Verdict:** sending only changed topics is safe for the KB. The den can still gain duplicates, which is why the index lines are sent (section 5).

## 10. The topic index

Each topic has one index line: id, title, summary. The consolidation call carries these for every untouched topic. The plan preview shows the size.

## 11. Record tidy at graduation

The Record is appended in batches by default. A fold on every log was too expensive. At graduation, one tidy pass rewrites it to remove duplicates.
- It extends the existing graduation final pass (`final-pass.ts`: once per feature by marker, re-read guard, ids unioned), not a new op and not a new `compactRecord` mode (owner decision 2026-12-01). The added part is the duplicate-removal mode and the preview. Today the final pass is wired for features only.
- The tidy rewrites a hub-held Record from the machine; which route carries it is open (F9d).
- Code checks that all observation ids are kept. On a miss, the original stays.
- It runs on the machine, inside the graduation preview, before distill: drain, tidy, distill.
- The cost estimate is shown first, and the write is guarded by a re-read.
- The preview shows the tidied Record next to the distilled contributions (new: today `GraduationPreviewResult` has contributions, folded observations, warnings, archive and token only).

## 12. Graduation flow and offline behaviour

1. A graduation is requested (`work.graduation-requested`, a new event, F7). The hub asks the machine or machines whose den holds topics sourced from the item. Normally that is the assignee wolf's machine. There is no holder.
2. The machine drains, tidies the Record, distills, and shows the preview.
3. On confirm, the machine files an approval request.
4. The hub delivers and archives on the owner's approval.
5. `onGraduated` runs the promote pass.

Refusals: `thread_running` (the assignee's live thread is running) and `not_ready`.

**Offline.** The machine is needed only to start (preview and confirm). That step shows "waiting for machine". The owner's approval works while the machine is offline. The `onGraduated` promote is machine-side, so it waits until the machine returns; that deferral, and how the hub finds the machines whose den holds topics for the item, are open (F9d).

## 13. Decisions

Settled by the owner on 2026-11-30:
1. Consolidation sends changed topics in full plus an index line per untouched topic. The size is shown in the plan.
2. There is an inbox, inside the wolf's den, for topics with no workspace. Avoiding misfiles matters most.
3. The Record appends in batches. One tidy pass at graduation removes duplicates.
4. The graduation preview shows the tidied Record beside the distilled contributions.
5. Graduation offline: the machine is needed only to start. Approval works offline.
6. A `work:` topic is never promoted directly.
7. Contributions carry `change`, `target`, `anchor`, and for updates `targets`, `baseHash` and `diff`.
8. Memory is draft settled. `nearest` is the hub KB search, with the mirror as the offline fallback.

## Verified against code

Date: 2026-12-01. Report: `verify/08.md`. Fold-in: work-wolfpack-RdH8wNG.

What changed in this fold-in:
- Section 1 corrected: the threshold is a `wolf.yaml` setting (default 20000), the trigger is `hybrid`, and the daily pass and the final-pass tidy already exist. Section 5 keeps `hybrid` (owner answer).
- Section 11: the Record tidy extends the existing final pass (owner answer), with no new `compactRecord` mode. The preview showing the Record is marked new.
- The stale-vector claim in section 9 is removed: the sweep takes one contribution per tick, so it cannot happen today.
- Marked new: `POST /v1/kb/search` (F8, `match` stays), `KbPort` (F9b), `memory/plan` (F9a), prompt templates, the focus consumer, `thread.closed`, `work.graduation-requested`, the observation shape and the den layout (F9c, with the den and pool migration as a task). Contribution fields are marked as mostly built; only `diff` and a typed schema are missing.

Open for the build:
- Which route carries a machine-side Record rewrite, since the Record is hub-held (F9d).
- How the hub finds the machines holding topics for an item, and how the promote after offline approval is deferred (F9d).
- How the observer learns the focus per message (F13, F9c).
- The session topics tier and the work-log and work-memory bodies (F9c).
- Pin the daily pass inside auto-consolidate with a test before changing when consolidation runs (F9a).
