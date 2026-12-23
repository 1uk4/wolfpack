# Knowledge

Status: stub, opened by F8 (`work-wolfpack-5GG324z`). F8 fills this page in as it builds; later features (F9a to F9d, F10) update it.

This page will describe the knowledge system as built: the `@wolfpack/kb-store`, `kb-curate` and `kb-read` packages (over `kb-core`), the writer queue, the entry schema, the hub KB routes (search, settings, curation plan, owner management) and the audit. It is the as-built view. The design lives in the restructure docs, which are frozen:


Where the code deviates from those docs, the reason is recorded in `docs/architecture/decisions/NNNN-short-title.md`.

## Settings

Task `work-wolfpack-s6JUi4E`. The hub keeps the KB settings in `<dataDir>/kb-settings.json`: hubd's own state, next to `prefs/`, written atomically, never inside the KB store. The file holds only what the owner changed; every other value is today's tuning (`SWEEP` in `packages/engine/src/config/tuning.ts`, `SPLIT_FAT` in the kb split rules). A hand-edited file that breaks the invariants below falls back to the defaults.

| Setting | Default | Notes |
|---|---|---|
| `curator.enabled` | on | Also `HUBD_CURATOR` (unset = on). |
| `merge.low` | 0.69 | Top score below this: create, no model call. |
| `merge.high` | 0.90 | At or above this with a lead of `margin`: merge, no model call. |
| `merge.margin` | 0.03 | Lead over the runner-up that `high` needs. |
| `merge.nearMiss` | 0.80 | A create whose nearest entry scored this or more gets a second look. |
| `merge.candidates` | 3 | Candidates shown to the subject check. |
| `merge.sizeLimit` | 12000 | Merge-target size guard in characters (2 x the 6000 body cap). A value below 6000 is accepted but makes almost nothing mergeable. |
| `rebuild.auto` | off | Queue a rebuild preview when a section outgrows the split threshold. |
| `knowledge.enabled` | on | See below. |

Read-only beside them (`rules` in the view): the split rules (oversized 6000 characters, shard divisor 7500, at most 8 shards, plus the section rules) and the curator's model per tier from the model table. There is no `merge.withinBatch`: the sweep takes one contribution per tick.

Routes (`packages/protocol/src/schema/kb/kb-settings.ts`):

- `GET /v1/kb/settings`: `{settings, defaults, rules}`. Console and browser tokens.
- `PATCH /v1/kb/settings`: a partial of the groups. Owner device only (403 `forbidden` otherwise). 400 `invalid_request` when the merged values break `low < nearMiss < high` or `margin < high`, or a number is out of range.
- `GET /v1/kb/curation/plan`: `{curatorRuns, knowledgeEnabled, queued, next, estimate}`. `next` is the one item the next tick takes (the oldest in the lane); `estimate` is `{embeddings, modelCallsMin, modelCallsMax}`: one embedding and one produce call when the merge band decides, up to three model calls in the ask band. It lists the lane and calls no model.

The curator reads the effective values at the start of every tick (`SweepTuning` on `runSweepTick`), so a PATCH applies to the next tick without a restart.

**`knowledge.enabled`.** Off: `POST /v1/contributions`, work graduation and the link's `contribute` frames are refused with the typed error `knowledge_disabled` (409; over the link the hub acks `rejected` with code `knowledge_off`; the worker holds the item in its outbox without counting a try, retries every `knowledgeOffRetryMs` (default 10 min) and logs once per outage, so topics stay on the machine). The curator does not run (`runOnce` answers `skipped`). Reads, the graph, the mirror and search keep working.

**Curator on by default (deploy note).** Before F8 the hub curator ran only when `HUBD_CURATOR` was set. It is now on unless set to `0`, `off`, `false` or `no`. Hubs that never set `curator.enabled` will start curating after the update; set it explicitly (`HUBD_CURATOR=0`, or `curator.enabled` off in the KB settings) to keep it off. A hub with a custom inbox or receipts lane (`HUBD_INBOX_ROOT`, `HUBD_RECEIPTS_ROOT`) stays off when the option is unset; an explicit `enabled: true` still refuses to start there. A fresh wolf-side sweep lease does not stop the start: each tick skips while it lasts (logged once). Before each tick the curator checks that the engine and the ONNX model dir are usable; if not, it skips with one warning. Timer ticks that fail with nothing processed back off (the wait doubles per failure, up to 30 minutes). `hubd dev` never curates.

**All-local.** The curator embeds with `resolveEmbedConfig()`, which honours `WOLFPACK_EMBED_PROVIDER=onnx` and `WOLFPACK_EMBED_MODEL_DIR` (in-process ONNX, no network). An all-local machine runs the curator with local ONNX embeddings by setting those two variables; nothing switches to ONNX automatically yet.

## Library split

Task `work-wolfpack-SwN5EGJ`. The KB code (once `packages/kb/src`, now split) has three parts: **store** (`packages/kb-store/src/store`, surface `@wolfpack/kb-store/store`) owns the on-disk KB: entries, sections, ledger, versions, locks, lease and the git commit. **Curate** (`packages/kb-curate/src/librarian`) is the sweep pipeline; it reaches storage only through `store/index.ts` and keeps its own ops-state in `librarian/curator-state.ts`. **Read** (`packages/kb-read/src/graph`, `packages/kb-store/src/sync`) never writes storage. Old `librarian/` paths for moved modules are re-export shims. `packages/kb-curate/src/librarian/boundary.test.ts` enforces it, with a shrinking debt list (only `librarian/domains.ts` remains) and a pinned allow list of ops-state and lane files; curate and read read entries, the domain list and the rebuild journal through store, and nothing inside imports an old-path shim. See [0008](decisions/0008-kb-store-boundary.md).

## Entry schema (F8-5)

An entry carries `workspace` (the store's domain name; `domain:` is mirrored for older readers) and `status: live|retired` (default `live`). It has no `section` field: `_sections.json` is the only membership source, and a legacy `section:` line is used only for unlisted entries. Old files parse as workspace + live. There is no `merge.withinBatch`; the sweep takes one contribution per tick. Details: `decisions/0009-entry-schema-compat.md`.

## Retired entries (F8-9)

A retired entry is hidden and kept forever (design 09 section 11). `retireEntries` (and `hubd kb-retire`) move `entries/<id>.md` to `retired/<id>.md` with `status: retired`, `retiredAt` and `reason`, keep the `versions/` snapshot and the `entry_retired` ledger event, and list the entry in the domain index `RETIRED.md` (same row format as `INDEX.md`). `INDEX.md`, the digest, the registry, `_sections.json`, the graph and `kb_access` never see it. Both paths sync to wolves. `POST /v1/kb/search` with `includeRetired: true` and the mirror fallback (which reads `RETIRED.md`) return retired hits marked `status: "retired"`; by default they are left out. The store offers `retireEntryFile`, `readRetired`, `listRetired`, `restoreRetired` (for F8-8) and `migrateRetiredFromVersions`. There is no purge; it will be a separate owner action with a preview. Layout and sync choice: ADR 0010.

**Migrating entries retired before this.** They sit in `versions/<id>/<ts>-retired.md`. The owner runs `migrateRetiredFromVersions(roots, domain, { dryRun: true })` first (it lists what would be indexed and writes nothing), then without `dryRun`, with the hub stopped or under the KB writer lock, then restarts so the revision scanner publishes `retired/` and `RETIRED.md`. It is idempotent and the hub never runs it at startup. A `hubd` command wrapping it is a follow-up.

## Management (F8-8)

Owner-only routes `POST /v1/kb/entries/{retire,move,delete,restore}` and `GET /v1/kb/entries/:id/history` (SDK `kb.retire`, `kb.move`, `kb.delete`, `kb.restore`, `kb.history`). Each takes a required `reason`; without `confirm: true` it returns a preview (files, sections, the revision to restore from) and writes nothing. With `confirm: true` it applies one writer-queue batch: a `versions/` snapshot, the move or delete, `RETIRED.md`, the sections update and an `entry_managed` ledger line with actor, reason and revision. Restore returns the exact prior bytes, refuses an id or anchor clash with a 409 `details.kind` (`id_clash`, `anchor_clash`), and is itself audited. Delete is the purge: retired entries only, with a restorable snapshot. A cross-workspace move keeps the 7-character suffix but the id prefix becomes the new workspace. Confirm needs the per-entry hashes from the preview (409 `changed_since_preview` otherwise). The `wolfpack-kb` `retire` verb uses the same routes on a hub-owned store (credentials: `KB_HUB_URL` with `KB_OWNER_TOKEN`, else workerd `hub.json`). Details: ADR 0011.

## Contributions (F8-10)

One role rule, checked twice. A wolf may contribute to a workspace (KB domain) when the registry lists it, it is not retired and it is granted that domain (`packages/hubd/src/services/contributions/contribute-role.ts`; F6 replaces the grant with the role table, the call sites stay). A wolf with no domains granted has no access (an empty list is never "all", as for reads). An operator is never refused.

- **Submit.** `POST /v1/contributions` and the link `contribute` frame both call it. The route answers a typed `403 forbidden` (`details.reason: no_contribute_role`); the link acks `rejected` with code `no_role`. The worker holds the item in its outbox (not dead-lettered, no try counted), retries every `noRoleRetryMs` (default 10 min) and logs once per outage, like `knowledge_off`: the owner may grant the role later, so the refusal is not terminal. Nothing is stored and nothing is quarantined. A crawl release is filed through `KbPort.submit` into the wolf's inbox lane and delivered by the same outbox, so it is refused the same way when it arrives; before that the crawl scans each entry for secrets with the hub's own function, so a refused entry is reported and not submitted (decision 0084). There is no side door into the inbox.
- **Intake.** When the curator takes the item it asks again (`contributeGate` in the sweep). The hub records who submitted the item (`submitter: operator` in the stored file; no line means a wolf), and only wolf-submitted items are gated: an operator is the owner. A wolf that lost the role since submit has its item **parked**: kept under `parked/<wolf>/`, not applied, not dropped, with the reason in the receipt. Parked items show in the KB activity page (parked count and decision feed) Parked items are never retried by themselves: after the role is granted, run `wolfpack-kb unpark <wolf>[/<file>]`. Unpark puts the item back in the inbox, and the gate runs again at the next intake (so an item whose role is still missing parks again).
- **Receipts.** Each receipt carries `decision: create|merge|reject|parked`, `workspace` (F9b-4), `target_id` (create and merge: the entry; reject: the routing target when known) and `reason` (reject and parked). The fields are optional: receipts written before F8-10 have no decision and before F9b-4 no workspace, and still read. Crawl items yield the same receipts as any other contribution. `GET /v1/contributions/receipts` answers `{curated, receipts, next?}`: `curated` is the old list, `receipts` one typed page per contribution (query `limit`, `cursor`; schemas in `packages/protocol/src/schema/graduation/contribution-receipt.ts`), and `KbPort.receipts` reads it (decision 0082). A reject or parked receipt never retires a topic in memory (decision 0083).

## Events and the commit list (F8-11)

Schemas: `packages/protocol/src/v1/events.ts` (v1 data) and `schemas.ts` (the legacy `HubEvent` frames the hub emits today). Each emit site has a test that its payload parses (`hubd-kbevents.test.ts`); the v1 data schemas reject bad payloads (`v1/events.test.ts`).

| Emit site | Frame on the bus | v1 type (data) |
|---|---|---|
| KB commit (`emitKbChanged`) | `kb.changed {entryIds, domain?}` | `kb.committed {domain, commit}` |
| curator tick | `sweep_started`, `sweep_progress`, `sweep_item`, `sweep_finished` | `kb.curated {domain}` (pack-wide without a domain) |
| owner management batch | none yet (ledger `entry_managed`) | `kb.entry-managed {domain, entryId, action, actor, revision?}` |
| revision push to wolves (link) | `kb.changed {domain, rev, epoch}` (`LinkKbChangedSchema`) | not a bus event |

No kb event was renamed. Settings changes and contribution decisions have no event today (the ledger records decisions); add one together with its emit site. `GET /v1/kb/commits` (SDK `kb.listCommits`) lists commits newest first from the revision log, with actor and reason joined from `entry_managed`: ADR 0013.

Hub routes the CLI kb verbs use, all present: search `POST /v1/kb/search`, settings `GET/PATCH /v1/kb/settings`, plan `GET /v1/kb/curation/plan`, retire/move/delete/restore `POST /v1/kb/entries/<verb>`, history `GET /v1/kb/entries/:id/history`, commits `GET /v1/kb/commits`, changes `GET /v1/kb/domains/:domain/changes`.

## Design decisions

Settled by the owner during the restructure design; they hold unless a decision record above says otherwise.

### Knowledge

1. Search goes to the hub first, and falls back to the mirror when offline.
2. The curator is on by default everywhere, with a settings toggle.
3. `merge.withinBatch` is on. (Superseded 2026-12-01: dropped, see section 7.)
4. The KB is a core system with `knowledge.enabled` (on), plugin-shaped.
5. Retired entries are kept forever. Purge is manual.
6. Management is owner-only, with an audit (new work).
7. All KB writes go through the store's writer queue.
8. The settings defaults are today's tuning values.
9. `nearest` is the hub KB search, with the mirror as the offline fallback (section 8).
