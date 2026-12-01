# Verify 14-plan.md (build plan)

**Checked against:** branch `feat/home--docs-restructure-design-375ffd1f` after merging `wolf/1uk4` (merge commit `574a2c4f`), the 13 verify reports and the owner's answers of 2026-12-01.

Refs: `verify/NN §x` is a section of `verify/NN.md`; `14-plan.md:N` is a line of the plan. "Owner decision" means settled, not re-argued. Fold-in item stages were read from the Work API on 2026-12-01.

## Summary

- The plan's shape holds: four phases, F1 to F18, fold-ins by title. The reports add tasks to almost every feature and change sizes of F3, F9, F11, F14, F15, F16.
- F1 splits into F1a, F1b, F1c. Hub core, client and knowledge lanes start after F1b, so three threads can run (the cap).
- F9 is understated and becomes F9a to F9d. F4 is "generalise what exists", not new. F5, F1 carry more new work than written.
- Dependencies added: F9→F8, F8→F1, F11→F12, F15→F13, F16→F13, F13→hub approvals and F12, console offline KB→F12. F11→F10 is dropped with "cost today".
- Fold-in table: 2 rows are stale (shipped), 1 row changes meaning (`withinBatch` dropped), 8 rows need a note, 1 row is missing (plugin system timing). All 32 open features in the Work API are in the table or the initiatives.
- Open questions: all 5 answered. 38 doc answers are listed in section 4 for the fold-in task `work-wolfpack-RdH8wNG`.
- 10 inconsistencies between reports are in section 6; 3 need an owner call (`/hold` vs claim, `resync` vs `reset`, F5↔F6 order).

## 1. Plan changes

### 1a. F1 split (Owner decision)

Replaces `14-plan.md:23-30`. F1 as written mixes vocabulary, routes and reliability shapes; the reports add work to each (verify/02, 05, 06).

| Part | Content | Reports |
|---|---|---|
| F1a Vocabulary and types | New `@wolfpack/work` (WorkItem, WorkEvent, Stage, roles, phases, one "is done" helper); delete `engine/src/config/vocab.ts` as a source; the ≥13 done-set sites adopt the helper; `memory/work-log.ts` named a consumer; `@wolfpack/core` and personal out of core (from fold-in `work-wolfpack-90t8skP`) | verify/02 §Plan impact; verify/05 §Claims (done set) |
| F1b Routes, errors, headers | Route table as schemas; compat table old to new codes (`unauthorized`→`unauthenticated`, `not_ready` 409→422, If-Match 409→412 at cutover); keep `X-Protocol-Version` and `version_mismatch` (Owner decision), add `X-Wolfpack-Client`; pagination on every list route (new); cross-item batch PATCH with per-op `if_match` (new shape); `types`/`workspace` event filters; `machine_offline` code; code for idempotency body mismatch; explicit auth-exempt list (`/healthz`, `/v1/pair`); conformance harness extends `protocol/src/contract/suite.ts` | verify/06 §Plan impact, §Logic gaps 2, 9, 10; verify/07 §Plan impact |
| F1c Reliability shapes | Wire shapes only: Idempotency-Key record with body hash, ETag/revision field, outbox item type, conflict-card contract, signed-token claims; F4 implements them | verify/06 §Plan impact (F4); verify/13 §Plan impact |

Done when: F1a, F1b, F1c each have a schema-only done-when (hub, SDK and CLI import one source). Lanes start after F1b; F4 also needs F1c.

### 1b. Lanes (Owner decision: after F1b)

- **A hub core (critical path):** F4 → F5 → F6 → F7 → F12.
- **B client:** F2 → F3; F16 (after F2); F14 (after F7).
- **C knowledge:** F8, F10, F9 (after F7; F9c after F13, see 1c).
- **Converge after F7 + F12:** F11, F13, F15.
- **Serial at the end:** F17, then F18.
- Max three feature threads at once (Owner decision), so lanes A, B, C map to the three threads; F1c runs beside F2/F8 start and gates only F4.
- Versions: 0.5.0 launch, 1.0.0 cutover (Owner decision). Usage views and the plugin system come after the cutover.

### 1c. Dependency corrections

| Feature | Change | Report |
|---|---|---|
| F9 | add F8 (`KbPort` hub search, typed contract, `POST /v1/kb/search`) | verify/08 §Plan impact; verify/09 §Plan impact |
| F9c (filing by focus) | add F13 (`thread.focus-changed`, `thread.closed`) and F7 (`work.graduation-requested`); none of these events exist | verify/08 §Plan impact |
| F8 | add F1 (role table, if §5 step 1 is enforced at the route) | verify/09 §Plan impact |
| F11 | add F12 (wolf-side presence emitter) | verify/11 §Plan impact |
| F11 | drop F10 dependency: "cost today" moves to the later usage views (Owner decision) | verify/11 §Plan impact |
| F11 | soft deps F7 (thread lifecycle events) and F13 ("answered" events) as emitters; 11↔12 node-id contract | verify/12 §Plan impact |
| F13 | add `hub-approvals.ts` path (part of F7) and F12 for the focus→presence field | verify/04 §Plan impact |
| F15 | keep F12, F13; add F4 (ring and cursor shapes); starts from zero hub thread routes | verify/04, 13 §Plan impact |
| F16 | add F13 for hub static hosting at `/` (hubd serves the build) | verify/13 §Plan impact |
| Console offline KB | add F12 (direct path in workerd) | verify/13 §Plan impact |
| F5 | note F6 (workspaces replace domains); F5 only does the `workspace:` rename, F6 owns semantics | verify/03 §Plan impact |
| F3 | cannot delete `kb`-over-SSH until F8/F9 land a hub kb route | verify/07 §Plan impact |
| F7 | add F1a (phases, done helper); archived event needed for close-on-archive | verify/04, 05 §Plan impact |
| F10 | `conv-N`→thread mapping is read-time and trails F13; budget enforcement place decided before task 5 | verify/10 §Plan impact |
| F14 | deps F2, F7 stay; adds F5 for per-wolf tokens | verify/03 §Plan impact |

### 1d. Size corrections

| Feature | Plan | New | Reason |
|---|---|---|---|
| F1 | L | F1a M, F1b M, F1c S/M | split; pagination, batch PATCH, code compat are new (verify/06) |
| F2 | L | L | repoint `HttpConsoleClient` consumers, status/logs methods (verify/06, 07) |
| F3 | M | L | 19 `process.exit` files, 17 CLI tests, `NO_COLOR`, `--kind`, `mesh` removal, Linux `hub service` (verify/07) |
| F4 | L | L, "generalise what exists" | idempotency store, SSE replay, ETag already in hubd; new: body hash, setting, filters, `reset` (verify/06 F4) |
| F5 | L | L (more new work) | per-wolf tokens, `machine:<id>` scope, importer, readers, `workspace:` rename (verify/03, 06) |
| F6 | L | L | stage-transition mechanism, role rewrites, archived and Inbox migration (verify/05) |
| F7 | L | L | second Work API, ledger migration, `/hold` behaviour change (verify/02) |
| F8 | L | L | write-queue fix smaller; owner routes, restore, search, settings added (verify/09) |
| F9 | L | F9a–d (see 5) | understated; contributions contract and final pass already exist (verify/08) |
| F10 | M | M, tasks resized | task 5 smaller; tasks 1-2 bigger; subagent inheritance exists (verify/10) |
| F11 | M | M+ | overlay migration, thread presence fields, activity history page (verify/11, 12) |
| F12 | L | L | `local.yaml`, ETag fetch, restart-on-change, presence frame (verify/03, 13) |
| F13 | L | L | long task list (verify/04) |
| F14 | S | M | `task_*` spans harness, memory, console (verify/02 §Plan impact); verify/07 said "unchanged", see section 6 |
| F15 | M | L | frame-aware relay, per-thread ring, cursor change, ping (verify/13) |
| F16 | M | M+ | six console modes to retire (verify/13) |
| F17 | L | L | extra tasks (1e) |
| F18 | L | L | extra tasks (1e) |

### 1e. Missing tasks by feature

**F1a**
- Delete `engine/src/config/vocab.ts` as a source; one phase-based "is done" helper adopted by ≥13 sites (verify/02, 05 §Plan impact).
- Archived is a flag: vocabulary, not stage (verify/05 §Plan impact).

**F1b**
- Compat table of old to new codes and statuses (verify/06 §Plan impact).
- Pagination on all lists; cross-item batch PATCH; event filters; `machine_offline`; code for body mismatch; auth-exempt list (verify/06 §Logic gaps 2, 9; verify/07 §Plan impact).
- Minimum client version setting and `X-Wolfpack-Client` parse rule (verify/06 §Logic gaps 10).
- Collection ETag and 304 rule (verify/06 §Logic gaps 4).
- Role → permission table for work routes; which scope the phone console carries (verify/06 §Logic gaps 5, 6).

**F2**
- Repoint `console-client.ts`, `direct-path.ts`, `pack-health.ts`, desktop and `cli/agent-client.ts` (verify/06 §Gaps).
- Pack, presence, usage, workspace and events methods; `status`, `logs` (follow) or drop those verbs (verify/07 §Plan impact).
- Header migration; retire `apps/console/proxy.ts` cookie-to-bearer with the static console (verify/06).

**F3**
- Remove `process.exit` from 19 files; `NO_COLOR`; rename `--profile`→`--kind` and `--host`; fix `add domain` help line (verify/07).
- Rewrite or delete 17 CLI test files (verify/07 §Gaps).
- Remove `mesh`, syncthing role, its test and infra docs together (Owner decision; verify/07).
- Keep the per-host agent behind SDK methods; needs a doc section (Owner decision; verify/07 §Gaps).
- Decide `hubd` and `wolfpack-kb` binaries (fold in or stay) (verify/07 §Plan impact).
- Cross-platform `hub service` (net-new on Linux) (verify/07).

**F4**
- Body hash in idempotency record (format change), 7-day setting, `hubd export` carries keys (verify/06).
- SSE `types`/`workspace` filter, per-scope filtering, `reset` (verify/06).
- Revision covers more than the body (`work-reads.ts:183`) (verify/02).
- Widen the contributions outbox: one directory, one id scheme, enqueue-time order, type field (Owner decision; verify/13 §Plan impact).
- Hub-raised conflict card on replay; offline-token proof first (`14-plan.md:291`) (verify/13).

**F5**
- One-shot `registry.json`→`pack.yaml` importer (Owner decision); F18 deletes the file (verify/03).
- Readers to move: KB `domain-registry`, librarian, memory CLI, console proxy routes (verify/03 §Plan impact).
- Per-wolf tokens as a scope change; host-scoped worker tokens accepted until F18 (Owner decision).
- Restart policy: live-apply keys devices/budget/channels/roles; models/plugins/runtime/persona restart the wolf only (Owner decision).
- Token-signing key in `pack.yaml` (verify/13 §Plan impact).
- Per-wolf read allow-list in pack config until roles land; roles source is the `pack.yaml` per-wolf map (Owner decision).
- Machine cap ownership (subagent slots) assigned to pack or wolfd config (verify/04 §Logic gaps).

**F6**
- `workspace.yaml` takes root, autosquash, merge style; `wolf.yaml` fallback for one release (Owner decision; verify/01).
- Standards loader keeps `discover.ts` override order; gate subagent isolation on `isolate`; console git row and branch graph behind capabilities (verify/01 §Plan impact).
- Rewrite `placementError`, `assertAdvanceable`, `readyToGraduate`, `canGraduate`, `syncFeatureStage`, `dependencyError` on roles/phases; add a stage-transition mechanism; route `claimItem` through the gate (verify/05).
- Archived stage→flag migration (archived=true, stage from event log, `shipped` fallback; Owner decision).
- Inbox container kept until F7 re-parenting, then a view; manual `blocked` and the derived chip both kept (Owner decision).
- Define deliverable roll-up for two nesting levels and which phases count as complete; `fields` mechanism or explicit deferral (verify/05 §Logic gaps).
- Roles block in `workspace.yaml` is derived output of `pack.yaml` (Owner decision).

**F7**
- Migrate `boundBy`, `log`, `container` out of existing ledgers (`work-import.ts`); old `work.bound`/`work.unbound`/notes ignored in the fold, rewritten at next compaction (Owner decision; verify/02).
- Handle the second Work API in `work-server`/`agent`; fix console and desktop callers; widen done-when to memory, kb, cli, agent (verify/02 §Plan impact).
- Move graduation model call from `memory/work/graduate.ts` to the hub curator lane; keep the wolf-side thread-closing hook; add `graduation` tier (verify/01).
- Home-thread observation route defined before the observation store (verify/01).
- `/hold` is a behaviour change vs claim (verify/02).
- `archived` event or `work.changed` reason (verify/04).
- Frontmatter `.md` stays as derived read-only copy (Owner decision).

**F8**
- Remove the four `unified.ts` write tools (Librarian write tools removed; owner routes and curator remain) (Owner decision; verify/09).
- Drop `merge.withinBatch` (Owner decision); no `section` on entries, `_sections.json` stays the source (Owner decision).
- Restore verb over `versions/`; actor and reason on ledger events; owner retire/move/delete with preview (verify/09).
- `POST /v1/kb/search` (new), `match` kept (Owner decision; verify/08 Q3).
- Settings, plan routes, `knowledge.enabled`; widen `kb-commits` allowed paths; retired-but-searchable storage decision; deploy note for curator default flip (verify/09 §Plan impact).
- Widen write queue to sections and ledger (verify/09).

**F9a–d** (verify/08 §Plan impact)
- F9a: settings, plan preview, index-line consolidation; pin the daily pass (`unified.ts:841`) with a test first; `consolidate.trigger` stays `hybrid` (Owner decision).
- F9b: `KbPort` and typed contract (remaining: typed wire schema, named `diff`, receipts per workspace); crawl client onto `KbPort.submit`.
- F9c: filing by focus, inbox, den and pool migration; session topics tier decision; deferred promote after offline approval.
- F9d: graduation tidy preview; `compactRecord tidy` extends `final-pass.ts` (Owner decision); Record rewrite route or hub-side tidy.

**F10**
- Remove hourly job (plist uninstall, install commands, `usage-schedule.ts`, tests) and `ingestUsageQuietly` (verify/10).
- Legacy readers kept for backfill, run only from wolfd, launchd job dropped (Owner decision).
- `thread` derived from `conv-N` at read time, no rewrite (Owner decision; trails F13).
- Harness hook at turn boundary for call-time stamping; console usage records in the later feature named in 10 §5 (Owner decision).

**F11**
- Contract first (`GraphNodeStatus`, thread presence fields in `activity.ts`) before `buildGraph`; wolfd emitter change (verify/11).
- Keep `core/graph/live/*` and feed it; wolf sends messages-waiting with heartbeat; `/v1/graph` honours per-domain scoping; cache-key decision for live fields; task graph as a view (Owner decision; verify/11).
- Append step in `POST /v1/activity`; client ids and hub dedupe; `machine` stamp; wolfd outbox sender in `run.ts`; all-local reader (verify/12 §Plan impact).
- Persist `curate-start`/`curate-done` in `activity.jsonl`; worker tokens read activity for subscribed domains (`readableKbDomains` pattern); minimal Activity history page (Owner decision).

**F12**
- `local.yaml` reader; ETag fetch; `wolf.yaml` generation in supervisor; config-change restart with live-apply list; presence frame replaces inventory reporter (verify/03 §Plan impact).
- Activity outbox; local work copy needs an owner doc (verify/13).
- Offline console reads the KB mirror via workerd direct path, read-only, local wolves' domains (Owner decision).

**F13**
- Retire `/v1/wolves/:name/threads` and 24 console proxies (verify/04).
- Migrate binding file and holder logic into focus; decide hub-side exclusivity; focus→presence payload; map `thread.focus-changed` onto today's hyphenated names (verify/04 §Logic gaps).
- Per-type size reporting over `session.sqlite`; retention = hide + sizes, delete deferred to an engine task (Owner decision).
- `process` threads stay outside, no bucket (Owner decision); thread archive is a new op beside closed-only remove (Owner decision).
- Precedence between switch card and scope card; thread id scheme for initiative/standalone feature/goal (verify/04).

**F14**
- `task_*` spans `harness/wolfd/thread-tools.ts` and `memory/src/work*`; per-wolf token scope vs "anything the CLI can" (verify/02, 07 §Logic gaps).

**F15**
- Frame-aware relay, per-thread 200 ring, cursor `<boot>:<seq>` (SDK uses numeric ids today), 25 s ping (verify/13).
- Resume owner decision (machine buffers or hub) and `machine_timeout` frame shape (verify/06 §Logic gaps 3, 8).

**F16**
- Browser SDK entry, hash router, one prefs key per concern (verify/13).
- hubd static hosting at `/` (dep F13); retire six console modes (verify/13).
- Model catalog moves to the hub Keys/settings side via `/v1` (Owner decision).

**F17**
- `POST /v1/stt/token`; `apps/desktop` and `runtime-preview.mjs` updates; retire `single-mac.ts`, `hub-auth.ts`, `response-cache.ts` (verify/13).
- Console `app/api/wolves/**` proxies (24 thread files) and 4 graduation proxies (verify/04, 01).

**F18**
- Delete wolf graduation routes and their 4 console proxies (verify/01).
- Legacy ledger compat for `work.bound/unbound/staged`; probe `/healthz` in `deploy-release.sh:506`; delete `@wolfpack/work-server` and `packages/agent` and its bin after the extension test fixture moves (Owner decision); rewrite test pins; `LINK_PROTOCOL_VERSION` handling (verify/06).
- Delete `registry.json` (after F5 importer); host-scoped worker tokens end (Owner decision).
- Rollback: post-cutover writes export-only (Owner decision). One PR `restructure`→`stable`.

### 1f. New build rules (Owner decisions)

- Integration branch `restructure` off `wolf/1uk4`; feature PRs go into it; F18 is one PR `restructure`→`stable`.
- As-built docs in `docs/architecture/`, one per system; `docs/architecture/decisions/NNNN-short-title.md` per deviation from design.
- Every build feature's done-when includes updating its architecture doc.
- Max three feature threads at once.
- `work-wolfpack-rlm4JsZ` is the initiative, F1 to F18 (as revised) its features; phases are a tag.

## 2. Fold-in table corrections

Stage = Work API on 2026-12-01. "Not verifiable" = body not read beyond title and stage; no report touches it.

| Row | Status | Correction | Evidence |
|---|---|---|---|
| `work-wolfpack-KUopKuw` Inbox | needs note | in_build: finish; F6/F7 keep the container until re-parenting, then a view | verify/05 Q3 |
| `work-wolfpack-IpsrlM6` Backup | ok | F18 scripted snapshot; rollback export-only | Owner decision |
| `work-wolfpack-uAajvvB` KB crawl | needs note | also depends on F9b (crawl client onto `KbPort.submit`) | verify/08 §Plan impact |
| `work-wolfpack-9XMAhft` Deferred small items | ok | not verifiable | stage idea |
| `work-wolfpack-addu2zw` Assistant features | ok | sits on F14 (now M) | verify/02 |
| `work-wolfpack-M70L5At` One New session | needs note | in_build; port in F17 | stage in_build |
| `work-wolfpack-XQp7Z6D` Client isolation | needs note | needs F5, F6 and the per-wolf read allow-list | Owner decision (01 Q2) |
| `work-wolfpack-VXTJfdG` Site delivery | ok | not verifiable | stage idea |
| `work-wolfpack-hFleDAY` Browser tools | ok | not verifiable | stage idea |
| `work-wolfpack-539r16r` Branch graph | ok | F6 capability work confirmed | verify/01 §Plan impact |
| `work-wolfpack-7czf7OS` Pack operations | needs note | in_build; also F12 (machine channel) | verify/07 §Gaps |
| `work-wolfpack-jMUGwDw` Console rewrites | ok | superseded by F16/F17 (plan says F17) | `14-plan.md:230` |
| `work-wolfpack-dcyQcRG` Subscription bridge | ok | plugin; after cutover | Owner decision |
| `work-wolfpack-X81Bly4` GitHub plug-in | ok | after cutover, after F6 adapter | Owner decision |
| `work-wolfpack-QPOylOu` Chat reliability | needs note | in_build; findings feed F13 | verify/04 (silent turns) |
| `work-wolfpack-8F2bt5H` Working memory buffer | ok | after F9a | not contradicted |
| `work-wolfpack-4K7xM9h` Add wolf from console | wrong detail | `machine add` bootstrap has no owner and no SSH provisioning path for `wolf add`; decide in F5/F3 | verify/07 §Logic gaps 1 |
| `work-wolfpack-4PbDuIi` Misfiled entries | ok | F8 curator placement | verify/09 |
| `work-wolfpack-ZRnt5Dc` Wolf settings fixes | ok | F17 | not contradicted |
| `work-wolfpack-9tI6KNu` Knowledge files | ok | later | not contradicted |
| `work-wolfpack-fLS3YcM` Redis bus | ok | later | not contradicted |
| `work-wolfpack-ynDfNj5` More hub features | ok | superseded by F5, plus F12 | verify/03 |
| `work-wolfpack-TJ3Gxwa` Workspaces as knowledge | needs note | in_build; same concept as F6 | stage in_build |
| `work-wolfpack-RGaz2E8` Plugin system | wrong timing | later means after the cutover (Owner decision), not "F3/F16 already manifest-shaped" | Owner decision |
| `work-wolfpack-ysFfEIF` Launch day | ok | unaffected; in_build | stage |
| `work-wolfpack-IZ56oJm` Developer Settings | ok | F17 | not contradicted |
| `work-wolfpack-y2wwFWc` Repo walkthrough | ok | unaffected; in_build | stage |
| `work-wolfpack-90t8skP` After-launch cleanup | needs note | memory extension to F9; core/personal to F1a; also unified.ts write tools to F8 | verify/09 |
| `work-wolfpack-aG2Lddy` Home messaging | ok | F13 | verify/04 |
| `work-wolfpack-N4HRh1U` Flat KB entries | STALE | shipped (stage archived, graduated); remove from table | verify/09 §Plan impact |
| `work-wolfpack-gP06ECh` KB overlap step | wrong detail | F8 keeps the overlap step; `withinBatch` is dropped | Owner decision (09 Q1) |
| `work-wolfpack-yT2ZIrx` Section tree growth | STALE | shipped (archived, graduated); remove | verify/09 §Plan impact |
| Usage full feature (no item) | needs note | after cutover; console usage records named in 10 §5; create item when initiative starts | Owner decision; verify/10 Q3 |
| Missing: `work-wolfpack-wb3J7pH` (this verify feature) | missing | add as "done before F1" row | Work API |
| Missing: initiatives `QObZyfs`, `Lu9c0ij`, `pXPqw6N`, `EcnJjJR`, `agV1iPM` | note | open initiatives with no row; they are parents, not fold-ins | Work API |

All other open features in the Work API are in the table.

## 3. Open questions (14-plan §5)

| Q | Answer |
|---|---|
| 1 Versions | Yes: 0.5.0 launch, 1.0.0 cutover (Owner decision). |
| 2 Where to build | Already settled in the doc (default yes, `14-plan.md:296`). Refined by Owner decision: integration branch `restructure` off `wolf/1uk4`, feature PRs into it, F18 one PR `restructure`→`stable`. |
| 3 Usage and plugin system | After the cutover (Owner decision). |
| 4 Initiative shape | Yes: `work-wolfpack-rlm4JsZ` initiative, F1–F18 as revised, phases a tag (Owner decision). |
| 5 Rollback data loss | Yes: post-cutover writes export-only (Owner decision). |

## 4. Decisions carried from the verify reports

For `work-wolfpack-RdH8wNG`. Report questions total 39; 06 Q2 (delete `work-server`) duplicates 02 Q2, so 38 answers.

- **01:** root, autosquash, merge style move to `workspace.yaml`; `wolf.yaml` fallback for one release. Per-wolf read allow-list in pack config until roles land. Roles source is the `pack.yaml` per-wolf map; `workspace.yaml` roles block is derived output.
- **02:** old `work.bound`/`work.unbound`/notes ignored in the fold, rewritten at next compaction. `@wolfpack/work-server` and `packages/agent` deleted in F18 after the fixture moves. Frontmatter stays as derived read-only copy.
- **03:** one-shot importer in F5, F18 deletes the file. Live-apply: devices/budget/channels/roles; models/plugins/runtime/persona restart the wolf. Host-scoped worker tokens accepted until F18.
- **04:** `process` threads outside the design. Thread archive new op beside closed-only remove. Retention hide + per-type sizes; delete deferred.
- **05:** archived items: archived=true, stage from event log, `shipped` fallback. `blocked` and derived chip both kept. Inbox container kept until F7 re-parenting.
- **06:** If-Match mismatch 412 at cutover (drop `stale_revision` unless outbox needs it). Keep `X-Protocol-Version`/`version_mismatch`; update 06 wording. (Work-server delete: see 02.)
- **07:** `--profile`→`--kind`. Per-host agent kept behind SDK methods until the machine channel carries logs (add doc section). `mesh` removed with syncthing role, test, infra docs.
- **08:** `compactRecord tidy` extends `final-pass.ts`. `consolidate.trigger` stays `hybrid`; reword §1. New `POST /v1/kb/search` in F8, `match` kept.
- **09:** drop `merge.withinBatch`. No `section` on entries. Librarian write tools removed; owner routes and curator remain.
- **10:** legacy readers kept for backfill, run from wolfd only, launchd job dropped. `thread` from `conv-N` at read time. Console usage records in the later feature named in 10 §5.
- **11:** keep and feed `core/graph/live/*`. Wolf sends messages-waiting with heartbeat. `/v1/graph` honours per-domain scoping.
- **12:** persist `curate-start`/`curate-done`. Minimal Activity history page in F11. Worker tokens read activity for subscribed domains.
- **13:** widen the contributions outbox (one dir, one id scheme, enqueue-time order, type field). Offline console reads KB mirror via workerd direct path, read-only. Model catalog moves to the hub via `/v1`.

Open doc-edit items from the logic gaps (no owner answer yet) go to the fold-in as "decide in doc": 04 focus exclusivity, `thread.focus-changed` naming; 05 deliverable roll-up, `blocked` exit; 06 which scope the phone console carries; 07 `work start` vs claim.

## 5. Revised feature list

| Feature | Lane | Size | Deps | Phase tag |
|---|---|---|---|---|
| F1a Vocabulary and types | root | M | none | 0 Foundations |
| F1b Routes, errors, headers | root | M | F1a | 0 |
| F1c Reliability shapes | root | S | F1a, F1b | 0 |
| F2 SDK | B | L | F1b | 0 |
| F3 CLI core | B | L | F1b, F2 | 0 |
| F4 Reliability primitives (generalise existing) | A | L | F1c | 0 |
| F5 Pack, machines, wolves, presence, identity | A | L | F1b, F4 | 1 Hub core |
| F6 Workspaces, kinds, stages, adapters | A | L | F1a, F5 | 1 |
| F7 Work items on the hub | A | L | F4, F6 | 1 |
| F8 Knowledge system | C | L | F1b | 1 |
| F9a Memory settings, plan preview, index lines | C | M | F8 | 1 |
| F9b `KbPort` and typed contract | C | M | F8, F7 | 1 |
| F9c Filing by focus, inbox, den migration | C | M | F9b, F13 | 1 |
| F9d Graduation tidy preview | C | S | F9b, F7 | 1 |
| F10 Usage groundwork | C | M | F1b | 1 |
| F11 Graph and Activity | conv. | M+ | F5, F7, F8, F12 (soft F13) | 1 |
| F12 workerd on the contract | A | L | F4, F5 | 2 Machines |
| F13 wolfd threads and focus | conv. | L | F7, F12 | 2 |
| F14 Wolf tools on the SDK | B | M | F2, F5, F7 | 2 |
| F15 Hub thread relay | conv. | L | F4, F12, F13 | 2 |
| F16 Console foundation | B | M+ | F2, F13 | 3 Console |
| F17 Console systems migration | serial | L | F5 to F16 | 3 |
| F18 Cutover release | serial | L | all | 4 Cutover |

After the cutover (no features yet): usage views, plugin system.

## 6. Inconsistencies between reports

1. **`/hold` vs claim/release:** 02 and 06 use claim and `boundBy`; 07 uses `work start|release` on `/hold`; verify/01 flagged it unreconciled (verify/07 §Logic gaps 3). No owner decision. Needs a call.
2. **`resync` vs `reset`:** verify/06 §Plan impact lists `resync→reset` in the F1 compat table; the owner kept `version_mismatch` naming only. Whether the SSE event is renamed is open.
3. **F5 vs F6 order:** verify/03 wants a note on F6 (workspaces replace domains) while the plan has F6 depend on F5. Resolved here by F5 doing the rename only; confirm.
4. **F14 size:** verify/02 says S→M; verify/07 says "unchanged". Revised list uses M.
5. **F9 deps vs lane C:** verify/08 wants F7/F13 events; lane C puts F9 after F7 only. F9c is therefore placed after F13.
6. **F11 deps:** verify/11 adds F12 (and F10 for cost); verify/12 adds F7 and F13. F10 is dropped (usage views are post-cutover); F13 kept soft.
7. **F4 outbox vs existing contributions outbox:** verify/13 (widen existing) vs verify/08 (contributions contract largely built in the memory package). F4 must widen that code, not add a second queue (Owner decision); F9b's remaining work is the typed schema only.
8. **Write-queue claim:** `14-plan.md:100` says F8 fixes the reorg hazard; verify/09 says the hub path is already queued and the gap is wolf-side tools and CLI.
9. **Count:** 13 reports × 3 questions = 39, owner brief says 38; 02 Q2 and 06 Q2 are the same question.
10. **Hub thread routes:** verify/04 says none exist; verify/06 says hub resolves machines via `/v1/link` with undefined frame shape. F15 carries both.
