# Step 14: Build plan

**Status:** Draft for owner review. Not started.
**Tracking item:** `work-wolfpack-rlm4JsZ`

This is one build plan for the full rewrite described in docs 01 to 13. It covers every open wolfpack feature too. The owner reviews it on GitHub, then creates an initiative from it.

**Scope of the planner's read:** the README and docs 01 to 13 in full, plus the list of open features. It did not read `current-api.md` or any code.
- **Sizes:** S, M and L are estimates.
- **Fold-ins:** judged from feature titles only, so they are inferences.
- **Unread lists:** each doc ends with an "Unread" list. That list becomes the first task ("verify before build") of the feature that needs it.

## 1. Phases and features

**Phases are tags on features, not work items,** because deliverables nest only two levels (doc 05).

**Parallel work:**
- F8 and F10 can run beside F5 to F7.
- F16 can start once F2 exists.

### Phase 0: Foundations

**F1 Contract and shared types** (docs 06, 02, 01) · L · deps: none
- **Tasks:**
  - a new `@wolfpack/work` package (WorkItem, WorkEvent, Stage);
  - the protocol rebuilt on the doc 06 section 1 conventions: error shape, `X-Wolfpack-Version`, 426, scopes, paging, ETag, `Idempotency-Key`;
  - the full route table and a typed event envelope;
  - strict schemas with no passthrough;
  - a route-conformance test harness.
- **Done when:** every route in the doc 06 map is a schema, and the hub, SDK and CLI import one source.

**F2 SDK (`@wolfpack/client`)** (docs 06, 07, 13) · L · deps: F1
- **Tasks:**
  - check `http.ts` for browser safety;
  - add a `./browser` export;
  - one method per route;
  - `pair(code)`, a token store and a revoke handler;
  - a resumable SSE hub (Last-Event-ID, reset);
  - prefs helpers;
  - a mock client.
- **Done when:** a browser page can pair, list work and tail events with no node imports.

**F3 CLI core** (doc 07) · M · deps: F1, F2
- **Tasks:**
  - a declarative command table (unknown flags rejected);
  - help and docs generated from the table;
  - exit codes 0 to 9;
  - profiles and login;
  - token lookup;
  - `--json` everywhere;
  - `wolfpack run` and `.wolfpack/commands.yaml` with hash trust.
- **Done when:** there is one grammar and `--json` works on every command.

**F4 Reliability primitives** (docs 06, 13 Hub-optional, 02) · L · deps: F1
- **Tasks:**
  - a per-item revision (ETag);
  - a hub idempotency store (7 days, editable);
  - a machine outbox library (durable, ordered replay);
  - hub-signed device tokens checked with a cached public key (72 hours);
  - the conflict card contract.
- **Done when:** a write queued offline replays exactly once, and a stale `If-Match` raises a card.

### Phase 1: Hub core and system libraries

**F5 Pack, machines, wolves, presence, identity** (docs 03, 06) · L · deps: F1, F4
- **Tasks:**
  - `pack.yaml` and `local.yaml`, with `wolf.yaml` generated;
  - the `/v1/pack`, `/machines`, `/wolves` and `/presence` routes;
  - `/v1/pair` and `/tokens`;
  - per-wolf, per-machine tokens;
  - `/v1/link` frames (replacing inventory);
  - the `hub service` commands;
  - a budget field (default none).
- **Done when:** `registry.json` and `domains.yaml` are gone, and the CLI `pack`, `machine` and `wolf` groups work.

**F6 Workspaces, kinds, stages, adapters** (docs 01, 05) · L · deps: F1, F5
- **Tasks:**
  - the workspace shape on the hub;
  - roles and phases;
  - kind and stage validation per workspace;
  - folder, git and github adapter capabilities on the client;
  - `workspace push` and `doctor`;
  - the Inbox as a setting.
- **Done when:** the wolfpack workspace runs from `workspace.yaml` with no hardcoded kind or stage names.

**F7 Work items on the hub** (docs 02, 01 Graduation) · L · deps: F4, F6
- **Tasks:**
  - one `/v1/work` (batch of at most 50, all or nothing);
  - one Record stream with editable caps;
  - `/hold`;
  - requests, approve and reject;
  - typed `work.*` events;
  - a graduation job (preview, confirm, status, observations) on the curator lane;
  - the graduation model tier.
- **Done when:** `/v1/workapi`, `X-API-Key` and the three work shapes are deleted from the hub code.

**F8 Knowledge system** (doc 09) · L · deps: F1
- **Tasks:**
  - split `@wolfpack/kb` into store, curate and read;
  - every write goes through the writer queue (fixes the reorg and retire hazard);
  - `merge.withinBatch`;
  - `POST /v1/kb/search`;
  - owner-only management with an audit (actor, reason, restore);
  - the settings and plan routes.
- **Done when:** management writes carry an actor and a reason, and a single entry can be restored.

**F9 Memory system** (doc 08) · L · deps: F4, F7, F8
- **Tasks:**
  - `@wolfpack/memory` with an injected `KbPort`;
  - filing by focus;
  - settings with a plan preview;
  - index-line consolidation;
  - editable prompt templates;
  - the contributions contract;
  - the Record tidy at graduation.
- **Done when:** consolidation sends only changed topics plus index lines, and shows the size before it runs.

**F10 Usage groundwork** (doc 10) · M · deps: F1
- **Tasks:**
  - event fields: machine, workspace, item, thread, step;
  - one price source with a pack override;
  - one ingest path (wolfd after each turn);
  - `@wolfpack/usage`;
  - `GET` and `POST /v1/usage`;
  - a daily hub summary.
- **Done when:** there is one price table, and the hourly job and `usage ingest` are removed.

**F11 Graph and Activity** (docs 11, 12) · M · deps: F5, F7, F8
- **Tasks:**
  - `@wolfpack/graph`;
  - `GET /v1/graph` with a 5 second cache;
  - `ledger/activity.jsonl`, read together with the work and KB ledgers;
  - `GET /v1/activity/history`;
  - the activity outbox;
  - the CLI `graph` and `activity` commands.
- **Done when:** both run through `/v1`.

### Phase 2: Machines on /v1

**F12 workerd on the contract** (docs 03, 13) · L · deps: F4, F5
- **Tasks:**
  - link frames;
  - pack sync with ETag;
  - `wolf.yaml` generation and wolfd restart;
  - outbox replay;
  - offline token checks;
  - a local work copy for `task_query`;
  - the direct path moved into workerd or the SDK.
- **Done when:** a wolf runs, reads local copies and queues its writes while the hub is down.

**F13 wolfd threads and focus** (doc 04) · L · deps: F7, F12
- **Tasks:**
  - merge session into thread (one id);
  - focus with the switch card;
  - one `/v1/threads` route set;
  - retention settings;
  - the subagent summary type (depth 1);
  - mid-build cards;
  - thread events.
- **Done when:** wolfd serves `/v1/threads/*` with no slug scheme.

**F14 Wolf tools on the SDK** (docs 07, 02) · S · deps: F2, F7
- **Tasks:**
  - the `task_*` tools become SDK wrappers;
  - a per-wolf token;
  - the memory and usage tools.
- **Done when:** a wolf can do anything the CLI can, under its own token.

**F15 Hub thread relay** (doc 13) · M · deps: F12, F13
- **Tasks:**
  - hub SSE over `/v1/link`;
  - a 200-frame ring buffer (`<boot>:<seq>`) with resync;
  - streaming attachments with a size limit;
  - `POST /v1/stt/token`.
- **Done when:** a phone thread streams through the hub and resumes after a drop.

### Phase 3: Console

**F16 Console foundation** (doc 13) · M · deps: F2
- **Tasks:**
  - the `src/systems/<name>` layout plus a lint rule;
  - a static export with hash routes and an old-path redirect table;
  - one SSE hub;
  - settings moved to `/v1/prefs` with a device cache;
  - a service worker, an offline banner and "as of" snapshots;
  - the hub serves the build at `/`, and the desktop app bundles it.
- **Done when:** an empty shell builds static, pairs and shows the banner.

**F17 Console systems migration** (doc 13) · L · deps: F5 to F15
- **Order:**
  1. Pack and Updates;
  2. Work;
  3. Knowledge;
  4. Memory;
  5. Thread: read-only first, then the turn, then attachments and speech-to-text;
  6. Graph, Activity, Usage and Workspace.
- **Also:**
  - an `/api` fallback flag until one clean release;
  - a one-time export of chats and jobs.
- **Done when:** all pages run on the SDK, and `app/api`, `src/server`, `proxy.ts` and `data/` are ready to delete.

### Phase 4: Cutover

**F18 Cutover release** (docs 01, 06) · L · deps: all
- **Tasks:**
  - the data migrations (section 4);
  - delete the old routes and the 91 proxies;
  - a 426 minimum version;
  - deploy the hub first, then workerd and wolfd, then the console;
  - a rollback tag and a ledger backup.
- **Done when:** every machine is on one tag set with no aliases.

## 2. Fold-in table

Inferred from feature titles only. Check each against its item before acting.

| Open feature | Decision | Reason |
|---|---|---|
| `work-wolfpack-KUopKuw` Inbox | Fold into F6, F7 | The Inbox becomes a workspace setting |
| `work-wolfpack-IpsrlM6` Backup and restore | Later | F18 uses a scripted snapshot meanwhile |
| `work-wolfpack-uAajvvB` KB crawl pack-wide | Later | Builds on F8 and F12 |
| `work-wolfpack-9XMAhft` Deferred small items | Unaffected | Triage after the cutover |
| `work-wolfpack-addu2zw` Assistant wolf features | Later | Sits on the SDK tools (F14) |
| `work-wolfpack-M70L5At` One New session | Finish now, port in F17 | In build |
| `work-wolfpack-XQp7Z6D` Client isolation | Later | Needs F5 and F6 |
| `work-wolfpack-VXTJfdG` Site delivery standard | Unaffected | A workspace standard |
| `work-wolfpack-hFleDAY` Browser tools | Later | Independent |
| `work-wolfpack-539r16r` Branch graph in wolfd | Fold into F6 | Git status and history become adapter calls |
| `work-wolfpack-7czf7OS` Pack operations | Fold into F5, F18 | Keep running until the cutover |
| `work-wolfpack-jMUGwDw` Console rewrites | Superseded by F17 | Check the AGPL provenance of anything that survives |
| `work-wolfpack-dcyQcRG` Claude subscription bridge | Later | A plug-in |
| `work-wolfpack-X81Bly4` GitHub plug-in | Later | After the F6 github adapter |
| `work-wolfpack-QPOylOu` Chat reliability checks | Finish now | Its findings feed F13 |
| `work-wolfpack-8F2bt5H` Working memory buffer | Later | A Memory setting after F9 |
| `work-wolfpack-4K7xM9h` Add wolf from console | Fold into F5, F17 | `wolf add` plus a pairing code |
| `work-wolfpack-4PbDuIi` KB misfiled entries | Fold into F8 | Curator placement |
| `work-wolfpack-ZRnt5Dc` Wolf settings fixes | Fold into F17 | The settings page is rebuilt |
| `work-wolfpack-9tI6KNu` Knowledge files | Later | The entry model has no file type |
| `work-wolfpack-fLS3YcM` Redis bus adapter | Later, reassess | The link design doesn't need it |
| `work-wolfpack-ynDfNj5` More hub features, hosts per wolf | Superseded by F5 | Re-scope the remainder |
| `work-wolfpack-TJ3Gxwa` Workspaces as pack knowledge | Fold into F6 | The same concept |
| `work-wolfpack-RGaz2E8` Plugin system | Later | F3 and F16 are manifest-shaped already |
| `work-wolfpack-ysFfEIF` Launch day 7 Dec | Unaffected | Non-code |
| `work-wolfpack-IZ56oJm` Developer Settings rebuild | Fold into F17 | The Settings system |
| `work-wolfpack-y2wwFWc` Repo walkthrough | Unaffected | Before launch |
| `work-wolfpack-90t8skP` After-launch cleanup | Partly folded | Memory extension goes to F9. `@wolfpack/core` and personal out of core go to F1. Lockfile, CI and grammY come later |
| `work-wolfpack-aG2Lddy` Home to thread messaging | Fold into F13 | Home focus and steering |
| `work-wolfpack-N4HRh1U` Flat KB entries | Fold into F8 | Doc 09 says it fits |
| `work-wolfpack-gP06ECh` KB overlap step | Fold into F8 | The merge and `withinBatch` change |
| `work-wolfpack-yT2ZIrx` KB section tree growth | Fold into F8 | Split on write |
| Usage full feature (no item yet) | Later | 12 to 14 tasks after F10 |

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
  - `work.bound` and `work.unbound` are ignored.
  - `domain` is renamed `workspace`.
  - Revisions are derived by replay (inferred).
- **Dens:** topics move to `den/<workspace>/topics`, `den/pack` and `den/inbox`. Untagged topics go to the inbox. Nothing is deleted. Reuse the existing den migration tool.
- **KB:** stays as it is. The mirror resyncs via reset.
- **Config:** a one-time generator builds `pack.yaml` from `registry.json` and `domains.yaml`, keeping the originals.
- **Usage:** the new fields are optional, so old rows stay valid.
- **Console `data/`:** exported once, then deleted.

**Cutover (F18), with no alias window**
1. Dry run on a copy of the hub host.
2. Freeze merges and writes.
3. Snapshot every ledger and den.
4. Deploy the hub, then workerd and wolfd, then the console.
5. Unfreeze.
6. Old clients get 426.

**Rollback:** keep the previous tag set and restore the snapshot. Writes made after the cutover are lost unless exported first.

**Other risks**
- **Size:** phases 0 to 3 must stay additive and unused until F18.
- **Hub host:** it has 1 CPU and a 30 second watchdog, so graduation and curation run as short jobs, one at a time.
- **Unread code:** each feature starts with its doc's unread list.
- **Offline auth:** signed tokens are new, so F4 should prove them first.

## 5. Open questions (with defaults)

1. **Versions:** is 0.5.0 for the launch and 1.0.0 for the cutover right? Default: yes.
2. **Where to build:** additive work on the home branch, then a separate cutover PR to stable. Default: yes.
3. **Usage full feature and the plugin system:** before or after the cutover? Default: after.
4. **Initiative shape:** `work-wolfpack-rlm4JsZ` becomes the initiative, F1 to F18 its features, and phases a tag. Default: yes.
5. **Rollback data loss:** are writes after the cutover export-only? Default: yes.
