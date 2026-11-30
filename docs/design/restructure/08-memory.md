# Step 8: Memory

**Status:** draft settled. Design only. Nothing here is built.
**Tracking item:** `work-wolfpack-rlm4JsZ`
**Builds in:** F9 (with F7 for graduation). See [14-plan.md](14-plan.md).

See 13-console.md § Hub-optional: contributions go through the machine outbox.

Memory is what a wolf learns while it works: observations, topics, and the knowledge it contributes to the KB. This step fixes where each part runs, how things are filed, what it costs, and how it meets the KB.

Not read yet: the observer, ledger, session, work-memory and work-log code; the graduation and memory-actions code; the hub curator and its contributions handler (the curator was checked for the merge findings in section 9, but not read in full). Verify these at build time.

## 1. Today

Stages:
- **Observe:** one model call per chunk of each assistant message.
- **Consolidate:** runs at a 20k-token threshold, or on a timer that drains the whole pool. It resends the whole topic store, which was 55 to 75% of spend.
- **Work record:** appends in batches of 6 observations or 10 minutes. A fold rewrites the record (cap 4000 characters).
- **Promote to den:** deterministic.
- **Promote pass:** manual, on graduation, or daily.
- **Distill:** 1 to 4 contributions per changed topic.
- **Graduation:** runs on the wolf.
- **Curator:** runs on the hub.

Problems:
- Cost is invisible, and the 20k threshold is hardcoded.
- Consolidation resends the whole store.
- Four triggers write the same topics, serialised only inside one process.
- Filing depends only on the `work:` stamp.
- The wolf owns graduation.
- One observation pool per wolf, across all workspaces.
- Distill imports KB internals.

## 2. The library and `KbPort`

`@wolfpack/memory` has no KB imports. It takes an injected port:

```
KbPort { nearest, lint, submit }
```

- `nearest` finds close KB entries (a hint only). It is the same search as the KB: `POST /v1/kb/search` on the hub, with the mirror's lexical search as the offline fallback (step 9).
- `lint` checks a contribution.
- `submit` sends it to the hub.

Memory never writes KB files, picks sections or merges. The KB side decides all of that.

## 3. Data model and filing

- **Observation:** `{id, text, threadId, ts, workspace, work?, source}`.
- **Topic:** filed under the wolf's den, in one of three places:
  - `den/<workspace>/topics/`
  - `den/pack/topics/` (pack-wide knowledge)
  - `den/inbox/` (no workspace yet)
- **Contribution:** see section 7.

**Filing is by focus.** Each observation is filed by the thread's focus at that moment (`thread.focus-changed`, step 4). Pack-wide material goes to `pack/`. Anything unclear goes to the inbox, because avoiding misfiles matters most.

The inbox is a folder inside the wolf's den, for topics that have no workspace yet. The den stays the wolf's memory. The inbox is only about which workspace a topic is filed under.

## 4. Machine and hub

| Where | What runs |
|---|---|
| Machine | observe, consolidate, topics, den, distill. Transcripts stay on the client and are kept. |
| Hub | contributions, the Record, the curator, graduation approval and delivery. |

## 5. Settings

Each setting is shown with its live size and cost. Every auto option is off by default.

| Setting | Default |
|---|---|
| observe | on |
| consolidate.trigger | threshold |
| consolidate.threshold | 20000 tokens |
| consolidate.send | changed topics in full, plus an index line for the rest |
| record.mode | append |
| promote.auto | off |
| extract.on-thread-end | off |
| budget | none |

**Plan preview:** `GET .../memory/plan` returns the next run's tokens and cost, including the size of the index lines.

**Consolidation sends** the changed topics in full, plus a one-line index (id, title, summary) of each untouched topic. This avoids resending the whole store, and still lets the model spot duplicates, because the den can otherwise gain duplicate topics.

## 6. Prompts and thread end

**Prompts are templates.** The observer, consolidation, work-record and distill prompts become editable templates, each with a reset. Golden tests pin the defaults.

**Thread end.** When a thread ends:
- the observer is flushed;
- an optional extract pass runs, priced and shown first (off by default);
- `wolfpack memory extract <thread>` can run it later.

`thread.closed` triggers the flush. When an item reaches done, a "promote related topics?" card is raised. It never acts on its own.

## 7. Memory and KB contract

- Memory submits contributions with `POST /v1/contributions`.
- It reads receipts and the hash check, plus `nearest`.
- It never writes KB files, picks sections or merges.
- The Record goes only through `appendRecord`.

**Contribution shape:**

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

`nearest` is settled (step 9): it is `POST /v1/kb/search` on the hub, with the mirror's lexical search as the offline fallback.

## 8. The work-topic rule

A topic tagged `work:` is refused at promote. Work knowledge reaches the KB only through graduation.

## 9. Curator merge findings

The curator merges by similarity, not by guarantee. Its order:
1. Alias: the same topic id updates its entry.
2. Anchor.
3. Cosine score: a high score merges, a middle score asks a model (`matchSubject`), and a near miss runs `confirmSubject`.
4. A size guard.

It can fail to merge when the entry is oversized, the embedder is down, the score is low, or two contributions arrive in the same sweep with stale vectors (unchecked).

`nearestEntries` is lexical TF-IDF over the INDEX file (top 6, needs a mirror). It is only a hint to distill and the curator.

**Verdict:** sending only changed topics is safe for the KB. The den can still gain duplicates, which is why the index lines are sent (section 5).

## 10. The topic index

Each topic has one index line: id, title, summary. The consolidation call carries these for every untouched topic. The plan preview shows the size.

## 11. Record tidy at graduation

The Record is appended in batches by default. A fold on every log was too expensive. At graduation, one tidy pass rewrites it to remove duplicates.
- It reuses `compactRecord` with `mode: "tidy"`.
- Code checks that all observation ids are kept. On a miss, the original stays.
- It runs on the machine, inside the graduation preview, before distill: drain, tidy, distill.
- The cost estimate is shown first, and the write is guarded by a re-read.
- The preview shows the tidied Record next to the distilled contributions.

## 12. Graduation flow and offline behaviour

1. A graduation is requested (`work.graduation-requested`). The hub asks the machine or machines whose den holds topics sourced from the item. Normally that is the assignee wolf's machine. There is no holder.
2. The machine drains, tidies the Record, distills, and shows the preview.
3. On confirm, the machine files an approval request.
4. The hub delivers and archives on the owner's approval.
5. `onGraduated` runs the promote pass.

Refusals: `thread_running` (the assignee's live thread is running) and `not_ready`.

**Offline.** The machine is needed only to start (preview and confirm). That step shows "waiting for machine". The owner's approval works while the machine is offline.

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
