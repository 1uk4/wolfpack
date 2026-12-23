# Memory

Status: as built by F9a (`work-wolfpack-2sstoGX`; this page `work-wolfpack-6mEJoy0`). Sections of doc 08 that belong to later features are listed at the end.

This page describes the memory system as built: the memory settings and their live size and cost, the consolidation plan preview, index-line consolidation, the editable prompt templates and the SDK methods that reach them. The design lives in the restructure docs, which are frozen:


Where the code deviates from those docs, the reason is recorded in `docs/architecture/decisions/NNNN-short-title.md`. See also [Knowledge](knowledge.md).

## Settings

[ADR 0020](decisions/0020-memory-settings-surface.md). `GET` and `PATCH /v1/wolves/:name/memory/settings` (SDK `client.memory.settings` and `client.memory.updateSettings`). One reader, `resolveMemorySettings` (engine `wolfconfig/memory-settings.ts`), gives value, default and source for each key; the memory extension, wolfd fallbacks and the route all read through it. PATCH goes through the one wolf.yaml writer, the schema is strict, and the change applies on wolf restart (`appliesOn: "restart"`). An existing wolf.yaml behaves exactly as before.

| Setting | wolf.yaml key | Default |
|---|---|---|
| observe | `memory.observe` (new) | on |
| consolidate.trigger | `memory.consolidation.trigger` | `hybrid` |
| consolidate.threshold | `memory.consolidation.threshold` | 20000 tokens |
| consolidate.interval | `memory.consolidation.interval` | 4h |
| consolidate.poolTarget, maxTopics | `memory.consolidation.poolTarget`, `.maxTopics` | 10000, 40 |
| consolidate.send | fixed, not patchable | changed topics in full plus index lines |
| record.mode | `memory.record.mode` (new; wins over `memory.workLog`) | `append` |
| promote.auto | `memory.promote.auto` (new) | off |
| promote.dailyPass | fixed, read-only | on |
| extract.onThreadEnd | `memory.extract.onThreadEnd` (new, stored only) | off |
| budget | pack.yaml `wolves.<name>.budget` (F5) | none; a direct wolfd call answers `null` (`readPackBudget()`), and the SDK overlays the pack's value on the view |

Each setting carries `live: {tokens, costUsd, costState}`. The consolidate rows take theirs from the plan.

### The daily promote pass

The promote pass runs once per UTC day, only after an auto-consolidate (threshold or timer). It is pinned by `extensions/wolfpack-memory/daily-pass.integration.test.ts` (`work-wolfpack-5E9GeUV`). `promote.auto` does not control it. Finding: the manual HTTP `POST .../memory/consolidate` does not run the daily pass; only the auto triggers do.

## Index-line consolidation

[ADR 0021](decisions/0021-index-line-consolidation.md). A consolidation sends the topics changed since the last successful run in full, plus one line `- <id> — <title>: <summary>` for each untouched topic. The marker is `<den>/memory/consolidate-state.json` (`{at, hashes}`), written atomically after a successful run. With no marker every topic goes in full, which is the old prompt byte for byte. If the model writes to a topic it only saw as an index line, the call repeats once with that topic in full. A write still blind after that is never applied over the unseen body: the first time the whole batch stays in the pool and the next run sends the aimed topics in full (the plan does the same); the second time the other writes land, the batch is archived and each blind write is saved as a new `<target>-unmerged` topic that says which topic it was meant for, so no fact is lost. One renderer (`renderExistingSection` in `@wolfpack/memory`) and one pure builder (`buildConsolidationPrompt`) serve both the call and the plan.

## Plan preview

[ADR 0022](decisions/0022-memory-plan-route.md). `GET /v1/wolves/:name/memory/plan` (SDK `client.memory.plan`) returns the next run's input tokens split into template, observations, full topics and index lines, a paged topic list, the estimated cost and the trigger state (`running`, `due`, `idle`, `disabled`). It calls no model, writes nothing and counts the same tokens as the real call. `trigger.nextTimerAt` is the extension's next interval tick (null when the extension runs no timer, for example under a host-owned timer or a threshold-only trigger); an elapsed timer with a non-empty pool reads as `due`. The cost is input tokens only (`costOf`, priced through F10's `estimate()`), a lower bound, and it is the first call's: the merge-safety rerun can repeat the call with more full topics (`attemptsMax: 2`). The plan uses the config the daemon is running (a PATCH applies on restart), while the settings view shows the file's values. A machine that is down answers `machine_offline`. `extract` is `null`, reserved for F13. `memory/topics` and `memory/observations` page with `limit` and `cursor`.

## Prompt templates

[ADR 0023](decisions/0023-memory-prompt-templates.md). The consolidation prompts are editable per wolf as `memory.consolidate-system` and `memory.consolidate-user`. The shipped defaults stay in code; an override is a file under `<wolf-home>/agent/prompts/`; reset deletes the override after a backup. A write must keep exactly the default's `{{placeholders}}`; a missing or unknown one is refused as `invalid_request` with `details: {kind: "placeholder", missing, unknown}`. An edit applies at the next consolidation and shows in the plan's size. The read-only `pipeline.consolidate*` catalog twins are gone; the console shows the `memory.*` ids. `pipeline.pack-digest` stays read-only.

## SDK and callers

| Need | SDK method |
|---|---|
| Settings | `client.memory.settings`, `client.memory.updateSettings` |
| Plan | `client.memory.plan` |
| Status, topics, observations | `client.memory.status`, `.topics`, `.observations` |
| Consolidate, promote | `client.memory.consolidate`, `client.memory.promote` |
| Prompt templates | the existing prompt ops (`PUT /v1/wolves/:name/prompts`) |

The console's memory reads (`apps/console/src/systems/memory/service.ts`; the old server's `memory-api.ts` was deleted in F18) go through the client, and nothing in the console, CLI or harness reads settings or the plan over raw HTTP, so F9a-7 moved no caller. The crawl client moved onto `KbPort` in F9b-5. Direct callers that stay: filing, den and graduation (F9c, F9d), and the `/work` reads in `memory-read.ts` and `work-record.ts` (F7, F5).

## `KbPort` and the contribution contract

Built in F9b (`work-wolfpack-vi9JhSr`). The design is 08. Memory §2 and §7, the KB side of the boundary is 09. Knowledge, and the checks against code are in verify/08.md.

- **The port.** `@wolfpack/memory` takes an injected `KbPort { nearest, lint, submit, receipts, check }` (types in `packages/memory/src/kb-port/kb-port.ts`; the KB-backed build is `createKbPort` in `@wolfpack/kb-read/client`, and the harness's `kbPortFor` is the host adapter; `packages/memory/src/testing/kb.ts` has an in-memory one). `submit` files a typed contribution into the wolf's inbox lane; `receipts` and `check` are reads (decisions 0080, 0082, 0084).
- **The contract.** One strict typed body, `ContributionInputSchema` in `@wolfpack/protocol`, with `diff` as a named field and the outbox item typed by its partial form (decision 0081). The hub still decides completeness.
- **Receipts.** One typed receipt per contribution: `workspace`, `decision` (`create`, `merge`, `reject`, `parked`), and the target or reason. `GET /v1/contributions/receipts` pages them; the old `curated` list rides the first page. A reject or parked receipt never retires a topic (decisions 0082 and 0083).
- **Who files.** Distill, graduation, the promote pass and the crawl all file through `KbPort.submit`. The crawl scans each entry for secrets first, so a refused entry shows in the release result and is never submitted. Delivery is the machine outbox, plus the wolfd feeder for a wolf with no workerd; those two are the only senders to `/v1/contributions` (decision 0084), and `packages/memory/src/kb-boundary.test.ts` fails on a third.
- **A release is queued, not sent.** A crawl release (and the dry-run preview) needs an inbox lane: with `WOLFPACK_HUB_URL` set but no `KB_OPS` it is refused before the user confirms. A released entry is queued in `<KB_OPS>/inbox/<wolf>`; it reaches the hub only when this machine's feeder runs (a wolf with `WOLFPACK_HUB_KB=1`, or workerd with `WORKERD_FEED=1`, which is off by default for link-only workerd). The release warns `NOT yet at the hub` and the release record carries `queued: true`; `via: "hub"` names the route, not a delivery.
- **No KB import.** Memory's pure helpers come from the leaf package `@wolfpack/kb-core` (`packages/kb-core`), which the kb-* packages and memory import (decision 0080, closed in F9b-6, `work-wolfpack-5m3Iw1E`). Memory names the kb-* packages only in its two standalone CLI composition roots, which build the port with `createKbPort`; `kb-boundary.test.ts` pins that. Docs 08 §3, §9 and §11 to §12 are later features.

## Filing by focus

As built in F9c (`work-wolfpack-4Yi8V9O`; docs task `work-wolfpack-BRC1R5q`). The design is 08. Memory §3 and §12, the checks are in verify/08.md. Decisions: [0055](decisions/0055-session-topics-tier-left-as-is.md), [0056](decisions/0056-work-log-and-work-memory-kept-keyed-to-focus.md), [0057](decisions/0057-den-layout-marker-and-filing-rule.md), [0058](decisions/0058-focus-stamped-at-capture.md), [0059](decisions/0059-den-migration-command.md). Everything here is additive and unused until F18: a den without the marker behaves exactly as before, and there is still one observation pool per wolf.

- **Layout and marker** (`packages/memory/src/den/layout.ts`). A den is `focus` only when `<den>/memory/layout.json` says `focus-v1`; anything else (no file, bad JSON, another value) reads as `legacy`, the old `<den>/memory/topics`. In the focus layout topics live in `<den>/<workspace>/topics` (for example `den/alpha/topics`), `<den>/pack/topics` and `<den>/inbox` (flat). A workspace name is one safe path segment that is not a reserved directory (`RESERVED_DIRS`: the directories code already keeps at a den root, plus `pack` and `inbox`); `isValidWorkspaceName` checks it and `placeDir` throws on a bad one.
- **The focus stamp** (`packages/memory/src/den/focus-stamps.ts`). F13 gives a message no focus, so the memory extension records one in `<den>/.memory/stamps/<thread>.jsonl`: one `{entryId, focus, at}` line per message, first write wins, so a replay never overwrites. The stamp is taken at the start of the next response hook and before a focus move, and it is held while a switch card is pending (while held, observation stops before the first unstamped message, so held notes are observed once the answer settles the focus). Observer chunks are split per focus, and each `Observation` carries `focus` (the stamp of its source messages, not the thread's focus when the observer ran).
- **The filing rule** (`packages/memory/src/den/filing.ts`, `placeFor`). All sources `pack`: pack is checked first. Any source with no focus: the existing place, else the inbox. Exactly one valid workspace among the sources: that workspace. A topic already in a workspace is never moved automatically (inbox to workspace is the only automatic move). Anything else (mixed, invalid): the existing place, else the inbox. The model cites sources and code decides the place; consolidation is still one model call. `work:` topics still never promote.
- **Consumers.** wolfd stamps before a focus move and calls `holdStamps(threadId, on)` when a switch card opens and closes: Yes files later messages under the new focus, Stay or Dismiss under the old. An unanswered card releases the hold after 30 minutes; closing the thread files held notes to its focus item. `thread.closed` calls the flush once; the observation watermark makes a repeat a no-op. All of it goes through the `MemoryActions` registry (`packages/wolfd/src/memory/actions.ts`). The hold is in memory and is lost on a wolfd restart.
- **Read paths.** `readDenTopics` (`packages/memory/src/den/den.ts`) reads by layout: legacy reads `memory/topics`, focus reads every place. `focus-readers.test.ts` fails when another den-topic reader bypasses it. A topic found in two places (a crash mid-move) is returned once, the newest copy. A write with no place goes to the existing file's place, else the inbox.
- **Legacy dens stamp too.** Stamping, `focus` on pool lines and per-focus observer chunks do not depend on the layout: a legacy den gets them as well, on purpose, so the stamps already exist when the den is migrated later. Only where topics are filed differs by layout.
- **Migration (since removed).** The old migration code and its CLI command are gone; it did this: It refuses a live wolf (it asks the wolfd socket), copies the old topics to `.memory/backup/migrate-<time>`, files each topic, rewrites the pool, writes the marker last and removes the old files, all under the pool lock. An old file is removed only while it still has the bytes that were copied; one rewritten meanwhile is recopied. A crash before the marker leaves the den legacy and a rerun gives the same result; a crash after it leaves old files that the next run removes once their copy is verified. The workspace of a work item is its domain, read from the id, the same as a focus (`packages/wolfd/src/wolfd/focus/focus.ts`); an id that does not resolve files to the inbox.
- **Name collision.** Here "inbox" is a den folder for topics with no workspace, not the contribution lane named `inbox` (see `packages/wolfd/src/memory/actions.ts` and the `KbPort` section above).

## Graduation tidy

As built (F9d, decision 0085): the hub's graduation preview job runs drain, tidy, distill in that order. The tidy is `tidyRecord` (a pure function in `packages/memory/src/work/record-tidy.ts`): it removes duplicate Record lines for any item kind, keeps every observation id and `distilled:` marker, and keeps the original on a lost id, a not-shorter answer, a failed call or an over-long result. It runs under the curator lane with the same cost cap as the distill (one `maxCostUsd` for both). The tidied Record is held with the stored preview and is shown as `record {before, after, status, reason?}` next to `cost {tidyUsd, totalUsd, capUsd}`; both fields are optional on the wire. Nothing is written until the owner confirms or approves: then `replaceRecordIfUnchanged` (`packages/hubd/src/services/work/work-writes.ts`) re-reads the Record and replaces it only when its hash still matches the one taken at preview; otherwise the original stays and the audit line says so. It is the only hub-side code that rewrites a Record. The held tidy rides on the filed approval request as `preview.tidy` (a declared field of the preview schema); the hub drops any `tidy` from a request a wolf files itself. A cost-cap refusal in the tidy ends the preview as `cost_cap_exceeded`; it is not reported as a failed model call.

**Machine discovery** (decision 0086). `graduationHolders` (`packages/work/src/ship/graduation-holders.ts`) names the machine of the item's assignee wolf and nothing else; an owner-assigned item has none. The busy check uses it. This deviates from 08 §12 ("machine or machines"): other machines whose den holds topics for the item are not asked, a follow-up.

**Offline deferral** (decision 0088). Approval and archive never wait for a machine. When an item graduates, the hub notes `{itemId, wolf, host, domain?, graduatedAt}` in `<dataDir>/pending-promotes.json` and sends the `graduation.promote` command to the holder machine (now if it is up; on each `online` presence change and `report` otherwise). workerd forwards it to wolfd (`POST /v1/wolves/:name/work/graduation/promote`). An answer of started or already clears the marker; no answer, or an error answer (the wolf has no memory hook yet), keeps it, and the hub waits 15 s after a refusal (not after a machine comes online). A marker expires after 30 days or when its wolf leaves that machine. The wolf claims each item in `<den>/wolfd/graduation-promoted.json` before it runs the promote pass, and the live `work.graduated` path claims through the same set, so an item is promoted once however it is told. A failing promote never undoes the graduation; `work:` topics are still refused at promote.

**Done event** (decision 0087). When an item moves into a done stage (`shipped`, `live`) from a stage that is not done, the hub emits `work.done {itemId, stage}` next to `work.stage-changed`. The "promote related topics?" card of 08 §6 is not built: it is deferred to the console work (F17), and nothing acts on the event.

**Knowledge off** (decision 0089). The hub KB setting `knowledge.enabled` (default on, absent means on; `PATCH /v1/kb/settings`) off makes the preview start and confirm routes answer `409 knowledge_disabled` before the job exists, so no tidy or distill call is made and nothing is stored. The legacy wolf-side `previewGraduation` does not read hub settings.

The design is 08. Memory §11 and §12 (Record tidy at graduation; graduation flow and offline behaviour), and the checks against code are in verify/08.md. Feature F9d (`work-wolfpack-HB90nJp`) fills this section in as its tasks land.

## Waiting on other features

- F13: the extract pass (`extract` in the plan, `extract.onThreadEnd` acting).

## Sections of doc 08 and their state

| Doc 08 section | State |
|---|---|
| 1. Today (observe, consolidate, work record, promote, distill, graduation) | Exists; daily pass pinned (above). |
| 2. The library and `KbPort` | Built (F9b); memory imports no KB helper: they live in `@wolfpack/kb-core` (ADR 0080, closed in F9b-6). |
| 3. Data model and filing | Built (F9c, above); unused until F18. |
| 4. Machine and hub | Settings and plan answer `machine_offline`; the rest is later. |
| 5. Settings, plan preview, index lines | Built (above). |
| 6. Prompts as editable templates | Built; reset is `DELETE /v1/wolves/:name/prompts/:id` (SDK `wolves.resetPrompt`). Thread end: F13. |
| 7. Memory and KB contract | Built (F9b): typed body, receipts per workspace, port reads. |
| 8. The work-topic rule | Exists; the `work:` refusal is unchanged. |
| 9. Curator merge findings | Receipts carry the decision and reason (F9b-4); the rest is later. |
| 10. The topic index | Built as index lines (above). |
| 11. Record tidy at graduation | Built (F9d, Graduation tidy above). |
| 12. Graduation flow and offline behaviour | Built: filing and migration (F9c), graduation preview and offline deferral (F9d), both above. |
| 13. Decisions | Design only. |

## Design decisions

Settled by the owner during the restructure design; they hold unless a decision record above says otherwise.

### Memory

1. Consolidation sends changed topics in full plus an index line per untouched topic. The size is shown in the plan.
2. There is an inbox, inside the wolf's den, for topics with no workspace. Avoiding misfiles matters most.
3. The Record appends in batches. One tidy pass at graduation removes duplicates.
4. The graduation preview shows the tidied Record beside the distilled contributions.
5. Graduation offline: the machine is needed only to start. Approval works offline.
6. A `work:` topic is never promoted directly.
7. Contributions carry `change`, `target`, `anchor`, and for updates `targets`, `baseHash` and `diff`.
8. Memory is draft settled. `nearest` is the hub KB search, with the mirror as the offline fallback.
