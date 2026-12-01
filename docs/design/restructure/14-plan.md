# Step 14: Build plan

**Status:** Revised on 2026-12-01 from the plan review (`verify/14-plan.md`) and the folded docs 01 to 13. This is the build source. Not started.
**Tracking item:** `work-wolfpack-rlm4JsZ`

This is one build plan for the full rewrite described in docs 01 to 13. It covers every open wolfpack feature too. The owner creates the initiative from it.

- **Sizes:** S, M, M+ and L are estimates.
- **Fold-ins:** stages read from the Work API on 2026-12-01 (section 2).
- **Unread lists:** each doc ends with an "Unread" list. That list becomes the first task ("verify before build") of the feature that needs it.
- **Package name:** the shared work types live in a new `@wolfpack/work` package (doc 01). `@wolfpack/core` only shrinks: personal code moves out of it (F1a).

## 1. Phases, lanes and features

**Phases are tags on features, not work items,** because deliverables nest only two levels (doc 05).

### Lanes

At most three feature threads run at once. Lanes start after F1b; F1c runs beside the first F2 and F8 work and gates only F4.
- **A, hub core (critical path):** F4 → F5 → F6 → F7 → F12.
- **B, client:** F2 → F3. F14 starts after F7. F16 starts after F13.
- **C, knowledge:** F8, F10, then F9a to F9d (F9b after F7, F9c after F13).
- **Converge after F7 and F12:** F11, F13 and F15.
- **Serial at the end:** F17, then F18.

### Feature table

| Feature | Lane | Size | Deps | Phase tag |
|---|---|---|---|---|
| F1a Vocabulary and types | root | M | none | 0 Foundations |
| F1b Routes, errors, headers | root | M | F1a | 0 |
| F1c Reliability shapes | root | S | F1a, F1b | 0 |
| F2 SDK | B | L | F1b | 0 |
| F3 CLI core | B | L | F1b, F2 (`kb` verbs wait on F8) | 0 |
| F4 Reliability primitives (generalise existing) | A | L | F1c | 0 |
| F5 Pack, machines, wolves, presence, identity | A | L | F1b, F4 | 1 Hub core |
| F6 Workspaces, kinds, stages, adapters | A | L | F1a, F5 | 1 |
| F7 Work items on the hub | A | L | F1a, F4, F6 | 1 |
| F8 Knowledge system | C | L | F1b | 1 |
| F9a Memory settings, plan preview, index lines | C | M | F8 | 1 |
| F9b `KbPort` and typed contract | C | M | F8, F7 | 1 |
| F9c Filing by focus, inbox, den migration | C | M | F9b, F13 | 1 |
| F9d Graduation tidy preview | C | S | F9b, F7 | 1 |
| F10 Usage groundwork | C | M | F1b (`conv-<id>` lookup trails F13) | 1 |
| F11 Graph and Activity | converge | M+ | F5, F7, F8, F12 (soft F13) | 1 |
| F12 workerd on the contract | A | L | F4, F5 | 2 Machines |
| F13 wolfd threads and focus | converge | L | F7, F12, `hub-approvals.ts` | 2 |
| F14 Wolf tools on the SDK | B | M | F2, F5, F7 | 2 |
| F15 Hub thread relay | converge | L | F4, F12, F13 | 2 |
| F16 Console foundation | B | M+ | F2, F13 | 3 Console |
| F17 Console systems migration | serial | L | F5 to F16 | 3 |
| F18 Cutover release | serial | L | all | 4 Cutover |

After the cutover (no features yet): usage views and the plugin system (section 5).

### Dependency corrections (from the plan review)

- F8 → F1b (role table at the route).
- F9b → F7 (`work.graduation-requested`); F9c → F13 (`thread.focus-changed`, `thread.closed`).
- F11 → F5, F7, F8, F12; not F10, because cost moves to the later usage views. F13 is a soft dependency (answered events).
- F13 → F7, F12 and `hub-approvals.ts` (part of F7).
- F15 → F13 and F4; F16 → F13 (the hub serves the build at `/`).
- Hub static hosting → F16. Offline KB in the console → F12.
- F5 does the `workspace:` rename only; F6 owns the semantics.
- F3 cannot drop `kb` over SSH until F8 lands the hub kb route.
- F14 adds F5 for per-wolf tokens. F7 adds F1a (phases, done helper).

### Phase 0: Foundations

**F1a Vocabulary and types** (docs 01, 02, 05) · M · deps: none
- **Lane:** root. **Phase:** 0 Foundations.
- **Tasks:**
  - a new `@wolfpack/work` package (WorkItem, WorkEvent, Stage, roles, phases); the name is `@wolfpack/work` everywhere (doc 01 settles it);
  - one phase-based "is done" helper; the done set is hardcoded in 13 places today, and all adopt the helper;
  - delete `engine/src/config/vocab.ts` as a source;
  - archived is a flag: vocabulary, not a stage;
  - `memory/work-log.ts` named as a consumer;
  - take personal code out of `@wolfpack/core` (from `work-wolfpack-90t8skP`).
- **Done when:** one source of work vocabulary, no copy of the done set, and `docs/architecture/work.md` exists.

**F1b Routes, errors, headers** (docs 06, 07) · M · deps: F1a
- **Lane:** root. **Phase:** 0 Foundations.
- **Tasks:**
  - the full route table as strict schemas (no passthrough);
  - a typed event envelope, including `thread.closed` and `work.graduation-requested` (04 and 06 do not list them; 08 and 10 need them);
  - compat table of old to new codes and statuses: `unauthorized`→`unauthenticated`, `not_ready` 409→422, If-Match 409→412 at cutover; drop `stale_revision` unless outbox replay needs it;
  - keep `X-Protocol-Version`, `version_mismatch` (426) and SSE `resync`; add `X-Wolfpack-Client`, its parse rule and a minimum-version setting;
  - pagination on every list route;
  - collection ETag and 304 rule;
  - cross-item batch PATCH with per-op `if_match`;
  - `types` and `workspace` event filters, and a per-scope filter rule;
  - new codes: `machine_offline` (07 exit 8) and `idempotency_mismatch` (422);
  - auth-exempt list (`/healthz`, `/v1/pair`);
  - role-to-permission table for work routes (shared with F6) and which scope the phone console carries;
  - a route-conformance harness that extends `protocol/src/contract/suite.ts`.
- **Done when:** every route in the doc 06 map is a schema, the hub, SDK and CLI import one source, and the contract's architecture doc exists.

**F1c Reliability shapes** (docs 06, 13, 02) · S · deps: F1a, F1b
- **Lane:** root. **Phase:** 0 Foundations.
- **Tasks (wire shapes only; F4 implements):**
  - Idempotency-Key record with a body hash;
  - ETag and revision field;
  - outbox item type (work, Record, activity, contribution) with an ordering field;
  - conflict-card contract;
  - signed-token claims.
- **Done when:** each shape is a schema the hub and machines import.

**F2 SDK (`@wolfpack/client`)** (docs 06, 07, 13) · L · deps: F1b
- **Lane:** B. **Phase:** 0 Foundations.
- **Tasks:**
  - check `http.ts` for browser safety; the `./browser` entry is deferred to F16;
  - one method per route, including pack, presence, usage, workspace, doctor and kb methods;
  - `status` and `logs` (with follow) methods, or drop those verbs;
  - repoint `console-client.ts`, `direct-path.ts`, `pack-health.ts`, desktop and `cli/agent-client.ts`;
  - header migration;
  - a mock client.
- **Done when:** the CLI and wolf tools reach the hub through SDK methods only.

**F3 CLI core** (doc 07) · L · deps: F1b, F2
- **Lane:** B. **Phase:** 0 Foundations.
- **Tasks:**
  - a declarative command table (unknown flags rejected), with help and docs generated from it;
  - remove `process.exit` from 19 files; exit codes 0 to 9; `NO_COLOR`;
  - rename the worker/assistant `--profile` to `--kind`; the global `--profile` stays the CLI profile; `--host` becomes a positional machine;
  - profiles and login; token lookup (settle `WOLFPACK_TOKEN` versus the systemd credential order);
  - `--json` everywhere;
  - replace direct SSH in deploy, kb, host-add, host-redeploy, sandbox and the deployer;
  - remove `mesh` together with the syncthing role, its test and the infra docs;
  - fold the `hubd` and `wolfpack-kb` binaries into `wolfpack`;
  - rewrite or delete the 17 CLI test files that pin today's verbs;
  - the `kb` CLI waits on F8 (hub kb route); `memory` verbs wait on F9;
  - the per-host agent stays behind SDK methods until the machine channel carries logs;
  - `wolfpack run` and `.wolfpack/commands.yaml` with hash trust (decide where the hash lives and the wolf-side card);
  - cross-platform `hub service` (new on Linux); name the hub maintenance verbs and where `work doctor` checks live;
  - decide who runs the `machine add` bootstrap and how `wolf add` provisions without SSH (with F5, F12).
- **Done when:** there is one grammar, `--json` works on every command, and no command shells out over SSH.

**F4 Reliability primitives (generalise existing)** (docs 06, 13, 02) · L · deps: F1c
- **Lane:** A. **Phase:** 0 Foundations.
- **Tasks:**
  - body hash in the idempotency record (a format change), a 7-day editable setting, and `hubd export` carries the keys;
  - SSE `types` and `workspace` filters, per-scope filtering and keep the SSE event name `resync` (settled 2026-12-01, doc 06);
  - per-item revision over more than the body (`work-reads.ts:183`);
  - widen the existing contributions outbox rather than adding a second queue: work, Record and activity types, one directory, one id scheme, enqueue-time order, a type field;
  - hub-raised conflict card on replay; `stale_revision` only if replay needs it;
  - hub-signed device tokens with a cached public key (72 hours); prove offline auth first.
- **Done when:** a write queued offline replays exactly once, and a stale `If-Match` raises a card.

### Phase 1: Hub core and system libraries

**F5 Pack, machines, wolves, presence, identity** (docs 03, 06) · L · deps: F1b, F4
- **Lane:** A. **Phase:** 1 Hub core.
- **Tasks:**
  - `pack.yaml` and `local.yaml`; `wolf.yaml` generated;
  - a one-shot `registry.json` importer (F18 deletes the file); rename `domain:`→`workspace:` only (F6 owns semantics);
  - move the readers: KB `domain-registry`, librarian, memory CLI, console proxy routes;
  - `/v1/pack`, `/machines`, `/wolves`, `/presence`; `/v1/pair` and `/tokens`;
  - the token-signing key in `pack.yaml`;
  - per-wolf tokens and a `machine:<id>` scope; host-scoped worker tokens accepted until F18;
  - `/v1/link` frames replace inventory;
  - the `hub service` commands;
  - a budget field (default none, unenforced until usage views);
  - a per-host subagent-cap field (open: pack or wolfd config);
  - person-as-assignee for "retire reassigns to the owner" (open);
  - which scope the phone console carries (open, shared with F1b);
  - an interim per-wolf read allow-list in pack config until roles land.
- **Done when:** `domains.yaml` is replaced, `registry.json` is imported once, and the CLI `pack`, `machine` and `wolf` groups work.

**F6 Workspaces, kinds, stages, adapters** (docs 01, 05) · L · deps: F1a, F5
- **Lane:** A. **Phase:** 1 Hub core.
- **Tasks:**
  - the workspace shape on the hub; `workspace.yaml` takes root, autosquash and merge style, with `wolf.yaml` as a fallback for one release;
  - roles block in `workspace.yaml` is derived output of `pack.yaml`; role-to-permission table;
  - the stage-transition table (today `stageWork` is any to any);
  - `/hold` with assignee-only start and no `boundBy` (settled 2026-12-01, doc 02 §9); route it through the assign gate, replacing today's `claimItem` bypass;
  - rewrite `placementError`, `assertAdvanceable`, `readyToGraduate`, `canGraduate`, `syncFeatureStage` and `dependencyError` on roles and phases;
  - complete phase set and the ship roll-up for two nesting levels; initiative with only loose units;
  - archived stage→flag migration (`archived=true`, stage from the event log, `shipped` fallback);
  - split the console graduated/archived conflation;
  - the Inbox stays a container until F7 re-parents items, then becomes a view;
  - manual `blocked` and the derived chip both stay, with an exit rule;
  - `fields` mechanism deferred;
  - folder, git and github adapter capabilities on the client; the standards loader keeps `discover.ts` override order; gate subagent isolation on `isolate`; console git row and branch graph behind capabilities;
  - `workspace push` and `doctor`;
  - the interim `reads:` allow-list.
- **Done when:** the wolfpack workspace runs from `workspace.yaml` with no hardcoded kind or stage names.

**F7 Work items on the hub** (docs 02, 01 Graduation) · L · deps: F1a, F4, F6
- **Lane:** A. **Phase:** 1 Hub core.
- **Tasks:**
  - one `/v1/work`, batch of at most 50; decide what gives a mixed batch its all-or-nothing behaviour once the scratch copy goes;
  - per-item revision and the hub conflict card on replay;
  - migrate `boundBy`, `log` and `container` out of existing ledgers (`work-import.ts`); old `work.bound`, `work.unbound` and notes are ignored and rewritten at next compaction;
  - handle the second Work API in `work-server` and `agent`; fix console and desktop callers; widen done-when to memory, kb, cli, agent;
  - one Record stream with editable caps; `/hold` with assignee-only start and no `boundBy` (settled 2026-12-01, doc 02 §9); `claimItem` is today's code and is replaced here;
  - requests, approve and reject (`hub-approvals.ts`); `archived` event or `work.changed` reason;
  - typed `work.*` events and the `work.graduation-requested` emitter;
  - the observation landing route plus `flush` (hub-to-machine link command);
  - graduation job (preview, confirm, status, observations) on the curator lane; move the model call from `memory/work/graduate.ts` and keep the wolf-side thread-closing hook; `graduation` tier; `assignee_busy`;
  - deliverable roll-up; cancelled item's Record rule and the inbox rule for top-level initiatives;
  - frontmatter `.md` stays a derived read-only copy.
- **Done when:** `/v1/workapi`, `X-API-Key` and the three work shapes are deleted from the hub code.

**F8 Knowledge system** (doc 09) · L · deps: F1b
- **Lane:** C. **Phase:** 1 Hub core.
- **Tasks:**
  - split `@wolfpack/kb` into store, curate and read;
  - the hub write path is already queued; the work is wolf-side: remove the four `unified.ts` librarian write tools (the extension, prompt text and its test, telegram, the wolfd run);
  - widen `kb-commits` allowed paths (sections file, ledger, `versions/`);
  - `POST /v1/kb/search` (`match` stays); settings and curation-plan routes; `knowledge.enabled`;
  - owner management routes (retire, move, delete with preview) carrying actor and reason; a restore verb over `versions/`;
  - retired-but-searchable storage decision;
  - drop `merge.withinBatch`; the entry schema drops the required `section` (`_sections.json` stays the source);
  - where the role check runs; receipt contents; store-to-workspace mapping; all-local curation;
  - crawl contributions path; deploy note: the curator default flips on;
  - the overlap step and the section split on write stay.
- **Done when:** management writes carry an actor and a reason, and a single entry can be restored.

**F9a Memory settings, plan preview, index lines** (doc 08) · M · deps: F8
- **Lane:** C. **Phase:** 1 Hub core.
- **Tasks:**
  - pin the daily pass inside auto-consolidate (`unified.ts:841`) with a test first;
  - settings and `memory/plan` preview that shows size before running; `consolidate.trigger` stays `hybrid`;
  - index-line consolidation (send changed topics plus index lines);
  - editable prompt templates.
- **Done when:** consolidation sends only changed topics plus index lines and shows the size first.

**F9b `KbPort` and typed contract** (doc 08) · M · deps: F8, F7
- **Lane:** C. **Phase:** 1 Hub core.
- **Tasks:**
  - `@wolfpack/memory` with an injected `KbPort`;
  - the crawl client moves onto `KbPort.submit`;
  - typed wire schema for contributions, a named `diff`, receipts per workspace;
  - the contributions contract builds on F4's widened outbox, not a second queue.
- **Done when:** memory and crawl reach the KB only through `KbPort`.

**F9c Filing by focus, inbox, den migration** (doc 08) · M · deps: F9b, F13
- **Lane:** C. **Phase:** 1 Hub core.
- **Tasks:**
  - the focus consumer: how the observer learns the focus per message;
  - den layout `den/<workspace>/topics`, `den/pack`, `den/inbox`, and the den and pool migration (reuse the den migration tool);
  - decide the session-topics tier and the work-log and work-memory bodies;
  - `thread.closed` and `thread.focus-changed` consumers.
- **Done when:** observations file by focus and untagged topics land in the inbox.

**F9d Graduation tidy preview** (doc 08) · S · deps: F9b, F7
- **Lane:** C. **Phase:** 1 Hub core.
- **Tasks:**
  - the Record tidy extends `final-pass.ts` with a duplicate-removal mode (no new `compactRecord` mode);
  - the Record shown in the preview;
  - a Record rewrite route or a hub-side tidy;
  - promote deferred after offline approval; how the hub finds machines holding topics for an item;
  - graduation behaviour when `knowledge.enabled` is off.
- **Done when:** graduation shows a tidy preview before it writes.

**F10 Usage groundwork** (doc 10) · M · deps: F1b
- **Lane:** C. **Phase:** 1 Hub core.
- **Tasks (tasks 1 and 2 are bigger, task 5 smaller):**
  - event fields: machine, workspace, item, thread, step; stamping at the turn boundary through a harness hook;
  - one price source with a pack override and a table version;
  - one ingest path: wolfd after each turn, then `POST /v1/usage`; legacy readers kept for backfill and run from wolfd only;
  - remove the hourly job: install and uninstall commands, `usage-schedule.ts`, tests and the plist; delete `ingestUsageQuietly`;
  - `@wolfpack/usage` consolidation (most exists in the engine);
  - `GET /v1/usage` and a daily hub summary;
  - `conv-<id>`→thread lookup at read time (needs F13);
  - decide where budget enforcement runs (before task 5); per-machine switch versus plugin toggle; whether the summary carries `item`; the pack-level ledger location.
- **Done when:** there is one price table, and the hourly job and `usage ingest` are removed.

**F11 Graph and Activity** (docs 11, 12) · M+ · deps: F5, F7, F8, F12 (soft F13)
- **Lane:** converge. **Phase:** 1 Hub core.
- **Tasks:**
  - contract first: `GraphNodeStatus` and thread presence fields in `activity.ts`, before `buildGraph`; node-id mapping with Activity `target` kinds;
  - the wolfd emitter for messages-waiting, sent with the heartbeat;
  - `@wolfpack/graph`; `GET /v1/graph` with a 5 second cache, live fields layered on the client; scoping per domain with tests;
  - keep `core/graph/live/*` and feed it;
  - `ledger/activity.jsonl` read together with the work and KB ledgers;
  - `POST /v1/activity` rewritten as append-then-publish; client-generated ids and hub dedupe; persist `curate-start` and `curate-done`;
  - `GET /v1/activity/history` and SDK method; a minimal Activity history page;
  - worker tokens read activity for subscribed domains;
  - the CLI `graph` and `activity` commands;
  - update the tests that pin today (`hubd.kbgraph`, `hubd.activity*`, `console/tests/core/graph/*`, `render-task-graph`).
- **Done when:** both run through `/v1`.

### Phase 2: Machines on /v1

**F12 workerd on the contract** (docs 03, 13) · L · deps: F4, F5
- **Lane:** A. **Phase:** 2 Machines.
- **Tasks:**
  - link frames; the presence frame replaces the inventory reporter (workerd probes wolfd);
  - pack sync with ETag; `local.yaml` reader; `wolf.yaml` generation in the supervisor; config-triggered restart with a live-apply key diff (devices, budget, channels, roles live; models, plugins, runtime, persona restart the wolf only);
  - the widened outbox: work, Record and activity types, replay in order; the activity outbox sender in `run.ts`;
  - a local work copy for `task_query` and an owner doc (writer, staleness rule, `If-Match` on replay);
  - `kb*` joins the direct allowlist so the offline console reads the KB mirror read-only;
  - offline signed-token auth; reconcile the 24 hour direct-path window with the 72 hour token;
  - the direct path moved into workerd or the SDK.
- **Done when:** a wolf runs, reads local copies and queues its writes while the hub is down.

**F13 wolfd threads and focus** (doc 04) · L · deps: F7, F12
- **Lane:** converge. **Phase:** 2 Machines.
- **Tasks:**
  - close the 24 old `/v1/wolves/:name/threads` routes and their console proxies;
  - merge session into thread (one id); decide the id scheme for initiative and standalone feature threads;
  - migrate the binding file and holder logic into focus; exclusivity through `/hold`;
  - `thread.focus-changed` and `thread.closed` on the wolfd events; presence `focus {workspace, itemId, since}`;
  - scope card takes precedence over the switch card;
  - one `/v1/threads` route set; per-type size reporting over `session.sqlite`; retention is hide plus sizes; conversation-row cleanup deferred to an engine task;
  - thread archive operation beside closed-only remove; `process` threads stay outside;
  - subagent summary type (depth 1); mid-build cards; thread events;
  - the owner "answered" events are posted by the console to the hub;
  - classifier: model call or heuristic (open);
  - adopt the `<boot>:<seq>` cursor in the SDK thread watch.
- **Done when:** wolfd serves `/v1/threads/*` with no slug scheme.

**F14 Wolf tools on the SDK** (docs 07, 02) · M · deps: F2, F5, F7
- **Lane:** B (after F7). **Phase:** 2 Machines.
- **Tasks:**
  - `task_*` tools become SDK wrappers; they span `harness/wolfd/thread-tools.ts` and `memory/src/work*`;
  - per-wolf token scope versus "anything the CLI can";
  - exact `task_*` schemas and `scheduledFor` callers;
  - the memory and usage tools.
- **Done when:** a wolf can do anything the CLI can, under its own token.

**F15 Hub thread relay** (doc 13) · L · deps: F4, F12, F13
- **Lane:** converge. **Phase:** 2 Machines.
- **Tasks:**
  - frame-aware relay over `/v1/link` (parses thread frames; hub thread routes start from zero);
  - per-thread 200-frame ring keyed by the `<boot>:<seq>` cursor, with resync;
  - 25 second ping;
  - link frame shape and `machine_timeout` (open); resume owner (machine buffers or hub);
  - streaming attachments with a size limit.
- **Done when:** a phone thread streams through the hub and resumes after a drop.

### Phase 3: Console

**F16 Console foundation** (doc 13) · M+ · deps: F2, F13
- **Lane:** B (after F13). **Phase:** 3 Console.
- **Tasks:**
  - `./browser` SDK entry, `pair(code)`, a token store, revoke handler;
  - prefs helpers and `/v1/prefs` with one key per concern and a device cache;
  - one SSE hub with `Last-Event-ID` and `resync`; hash router;
  - static export with an old-path redirect table;
  - the `src/systems/<name>` layout plus a lint rule;
  - a service worker, offline banner and "as of" snapshots;
  - retire six console modes; two remain (hub-served, desktop bundle);
  - hub static hosting at `/`; decide whether the phone is the hub-served build only during an outage.
- **Done when:** an empty shell builds static, pairs and shows the banner.

**F17 Console systems migration** (doc 13) · L · deps: F5 to F16
- **Lane:** serial. **Phase:** 3 Console.
- **Order:** Pack and Updates; Work; Knowledge; Memory; Thread (read-only, then the turn, then attachments and speech-to-text); Graph, Activity, Usage and Workspace.
- **Tasks:**
  - hub `POST /v1/stt/token`;
  - the model catalog moves to the hub via `/v1` (`src/agent/`);
  - `apps/desktop` and `runtime-preview.mjs` updates;
  - retire `single-mac.ts`, `hub-auth.ts` and `response-cache.ts`; split `sidebar.tsx`;
  - delete the 24 thread proxies and the 4 graduation proxies;
  - rewrite the tests that pin today (`proxy`, `direct-path`, `hub-events-bridge`, redirect, `desktop-payload`, `model-catalog`, `memory-api`, `client/src/http`);
  - an `/api` fallback flag until one clean release; a one-time export of chats and jobs.
- **Done when:** all pages run on the SDK, and `app/api`, `src/server`, `proxy.ts` and `data/` are ready to delete.

### Phase 4: Cutover

**F18 Cutover release** (docs 01, 06) · L · deps: all
- **Lane:** serial. **Phase:** 4 Cutover.
- **Tasks:**
  - the data migrations (section 4); legacy ledger compat for `work.bound`, `work.unbound`, `work.staged`;
  - delete the old routes, the 91 proxies and the wolf graduation routes with their 4 console proxies;
  - delete `@wolfpack/work-server` and `packages/agent` with its bin after the extension test fixture moves; rewrite test pins;
  - delete `registry.json`; stop accepting host-scoped worker tokens; drop the `wolf.yaml` fallback;
  - a 426 minimum version; `LINK_PROTOCOL_VERSION` handling; probe `/healthz` in `deploy-release.sh:506`;
  - deploy the hub first, then workerd and wolfd, then the console;
  - a rollback tag and a ledger backup; version 1.0.0;
  - one PR `restructure`→`stable`.
- **Done when:** every machine is on one tag set with no aliases.

## 2. Fold-in table

Stages read from the Work API on 2026-12-01. "Not verifiable" means no report touches the item.

| Open feature | Decision | Reason |
|---|---|---|
| `work-wolfpack-wb3J7pH` Verify the restructure design | Done before F1 | This verify feature |
| `work-wolfpack-KUopKuw` Inbox | Fold into F6, F7 | In build: finish it. The container stays until F7 re-parents, then a view |
| `work-wolfpack-IpsrlM6` Backup and restore | Later | F18 uses a scripted snapshot; rollback is export-only |
| `work-wolfpack-uAajvvB` KB crawl pack-wide | Later | Builds on F8, F9b (crawl client onto `KbPort.submit`) and F12 |
| `work-wolfpack-9XMAhft` Deferred small items | Unaffected | Triage after the cutover. Not verifiable |
| `work-wolfpack-addu2zw` Assistant wolf features | Later | Sits on the SDK tools (F14, now M) |
| `work-wolfpack-M70L5At` One New session | Finish now, port in F17 | In build |
| `work-wolfpack-XQp7Z6D` Client isolation | Later | Needs F5, F6 and the per-wolf read allow-list |
| `work-wolfpack-VXTJfdG` Site delivery standard | Unaffected | A workspace standard. Not verifiable |
| `work-wolfpack-hFleDAY` Browser tools | Later | Independent. Not verifiable |
| `work-wolfpack-539r16r` Branch graph in wolfd | Fold into F6 | Git status and history become adapter calls |
| `work-wolfpack-7czf7OS` Pack operations | Fold into F5, F12, F18 | In build: keep running until the cutover. Also the machine channel (F12) |
| `work-wolfpack-jMUGwDw` Console rewrites | Superseded by F16, F17 | Check the AGPL provenance of anything that survives |
| `work-wolfpack-dcyQcRG` Claude subscription bridge | Later, after the cutover | A plug-in |
| `work-wolfpack-X81Bly4` GitHub plug-in | Later, after the cutover | After the F6 github adapter |
| `work-wolfpack-QPOylOu` Chat reliability checks | Finish now | In build: its findings feed F13 |
| `work-wolfpack-8F2bt5H` Working memory buffer | Later | A Memory setting after F9a |
| `work-wolfpack-4K7xM9h` Add wolf from console | Fold into F5, F17 | `wolf add` plus a pairing code. `machine add` has no owner and no SSH provisioning path for `wolf add`: decide in F5 and F3 |
| `work-wolfpack-4PbDuIi` KB misfiled entries | Fold into F8 | Curator placement |
| `work-wolfpack-ZRnt5Dc` Wolf settings fixes | Fold into F17 | The settings page is rebuilt |
| `work-wolfpack-9tI6KNu` Knowledge files | Later | The entry model has no file type |
| `work-wolfpack-fLS3YcM` Redis bus adapter | Later, reassess | The link design doesn't need it |
| `work-wolfpack-ynDfNj5` More hub features, hosts per wolf | Superseded by F5, F12 | Re-scope the remainder |
| `work-wolfpack-TJ3Gxwa` Workspaces as pack knowledge | Fold into F6 | In build: the same concept |
| `work-wolfpack-RGaz2E8` Plugin system | Later, after the cutover | Owner decision. Not "manifest-shaped already" |
| `work-wolfpack-ysFfEIF` Launch day 7 Dec | Unaffected | Non-code; in build |
| `work-wolfpack-IZ56oJm` Developer Settings rebuild | Fold into F17 | The Settings system |
| `work-wolfpack-y2wwFWc` Repo walkthrough | Unaffected | Before launch; in build |
| `work-wolfpack-90t8skP` After-launch cleanup | Partly folded | Memory extension goes to F9. `@wolfpack/core` and personal out of core go to F1a. The `unified.ts` write tools go to F8. Lockfile, CI and grammY come later |
| `work-wolfpack-aG2Lddy` Home to thread messaging | Fold into F13 | Home focus and steering |
| `work-wolfpack-gP06ECh` KB overlap step | Fold into F8 | F8 keeps the overlap step; `merge.withinBatch` is dropped |
| Usage full feature (no item yet) | Later, after the cutover | Includes console chat and job usage records (doc 10 section 5). Create the item when the initiative starts |

**Shipped, removed from the table:** `work-wolfpack-N4HRh1U` Flat KB entries and `work-wolfpack-yT2ZIrx` KB section tree growth (both shipped, archived and graduated).

**Parents, not fold-ins:** the open initiatives `work-wolfpack-QObZyfs`, `work-wolfpack-Lu9c0ij`, `work-wolfpack-pXPqw6N`, `work-wolfpack-EcnJjJR` and `work-wolfpack-agV1iPM` have no row.

## 3. Launch and versions

**7 December ships the vision, the docs and the map on today's stack.** The rewrite is not on the launch path.

| Version | What it is |
|---|---|
| 0.5.0 | The launch, with one pack version across components |
| 0.9.x | Main-channel builds per phase, with the old routes still live |
| 1.0.0 | The cutover. `/v1` becomes the stable contract, and breaking changes go to `/v2` |

## 4. Risks and migration

**Data**
- **Work ledger:** `work-events.jsonl` stays append-only.
  - Notes fold into the Record.
  - `work.bound`, `work.unbound` and old notes are ignored by the fold and rewritten at the next compaction.
  - `domain` is renamed `workspace`.
  - Archived items get `archived=true`, with the stage from the event log (`shipped` fallback).
  - Revisions are derived by replay.
- **Dens:** topics move to `den/<workspace>/topics`, `den/pack` and `den/inbox`. Untagged topics go to the inbox. Nothing is deleted. Reuse the existing den migration tool.
- **KB:** stays as it is. The mirror resyncs via `resync`.
- **Config:** a one-time generator builds `pack.yaml` from `registry.json` and `domains.yaml`, a one-shot importer that keeps the originals until F18 deletes `registry.json`.
- **Usage:** the new fields are optional, so old rows stay valid.
- **Console `data/`:** exported once, then deleted.

**Cutover (F18), with no alias window**
1. Dry run on a copy of the hub host.
2. Freeze merges and writes.
3. Snapshot every ledger and den.
4. Deploy the hub, then workerd and wolfd, then the console.
5. Unfreeze.
6. Old clients get 426.

**Rollback:** keep the previous tag set and restore the snapshot. Post-cutover writes are export-only: they are lost unless exported first.

**Other risks**
- **Size:** phases 0 to 3 must stay additive and unused until F18.
- **Hub host:** it has 1 CPU and a 30 second watchdog, so graduation and curation run as short jobs, one at a time.
- **Unread code:** each feature starts with its doc's unread list.
- **Offline auth:** signed tokens are new, so F4 should prove them first.


## 5. Answered questions and post-cutover work

1. **Versions:** 0.5.0 for the launch, 1.0.0 for the cutover.
2. **Where to build:** settled already (see section 6).
3. **Usage views and the plugin system:** after the cutover.
4. **Initiative shape:** `work-wolfpack-rlm4JsZ` is the initiative, F1a to F18 its features, phases a tag.
5. **Rollback data loss:** writes made after the cutover are export-only.

**Post-cutover (no features yet):**
- usage views, including console chat and job usage records and cost on the graph (also cost on wolves and machines);
- the plugin system;
- moving `core/graph/live` onto `@wolfpack/graph`;
- the conversation delete engine task, then per-type delete-after-N-days.

## 6. Build rules

- Integration branch `restructure` off `wolf/1uk4`; feature PRs go into it; F18 is one PR `restructure`→`stable`.
- As-built docs: `docs/architecture/<system>.md`, one per system, plus `docs/architecture/decisions/NNNN-short-title.md` for each deviation from the design.
- Every feature's done-when includes its architecture doc.
- The design docs 01 to 13 are frozen after this fold-in; deviations go to decision records.
- At most three feature threads at once.
