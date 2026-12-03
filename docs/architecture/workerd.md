# workerd: the per-machine daemon

Status: as built by F12 (`work-wolfpack-Uf2EpVn`). Each section below says what exists; what is left for later is listed under Deferred.

workerd runs on every machine in the pack. It syncs the pack and generates each wolf's `wolf.yaml`, supervises the wolves on the machine, and reports presence over `/v1/link`. It keeps a durable outbox of writes, mirrors the KB and the work items locally, and serves the direct path. It also carries the machine command channel, which replaces the per-host agent. When the hub is down, workerd keeps the wolves running from local copies and queues writes for replay.

## Design

- [03. Pack, wolves, machines](../design/restructure/03-pack.md): `pack.yaml`, `local.yaml` and the generated `wolf.yaml` (section 2), presence frames (3), what restarts on a change (2).
- [13. Console](../design/restructure/13-console.md): the hub is preferred, not required (section 6); the single outbox, conflict cards, offline device tokens.
- [Reliability primitives](reliability.md): revisions, `If-Match`, `Idempotency-Key`, the outbox and replay as built by F4.
- [Pack, machines, wolves, presence, identity](pack.md): the hub side of the pack, presence and tokens.

## As built

### Presence

Built (decision 0030). One presence reporter (`presence.ts`) probes each wolfd (`/healthz`, as `proxy.ts` does); a wolfd that does not answer is offline with no threads. It sends one `report` frame over `/v1/link`: on welcome (when the welcome advertises `inventory`), when a wolf is added or removed, about a second after a wolf changes state, and every 30 s (`presenceEveryMs`). `machine` is not in the frame; the hub takes it from `hello`. `threads` stays empty until thread focus arrives (F13). The frame still carries `entries` (versions, key presence, update state) for the Pack panel; see Deferred. The separate inventory reporter is gone.

### Pack sync and local.yaml

Built (F12 task 3, `work-wolfpack-nDYafMa`; code in `packages/workerd/src/pack/`).

- **Fetch.** `sync.ts` sends `GET /v1/pack` with `If-None-Match` set to the ETag it holds (decision 0015). A 304 returns `unchanged`: no body is read, nothing is written, nothing restarts. A new ETag parses the body, writes `<stateDir>/pack-cache.json` (atomic, 0600) and returns `changed`. A hub that cannot be reached returns `offline` with the cached pack, so a down or all-local hub behaves the same. A restarted workerd loads the cache and still sends the ETag.
- **Runtime.** `runtime.ts` polls every 60 s (`createPackRuntime`), holds the current pack, reads `local.yaml` fresh, and calls `onChange` only when the revision changed. `run.ts` starts it with the hub link.
- **`local.yaml`** (`<stateDir>/local.yaml`, read only through `local.ts`): the protocol's `LocalFile` (`machine`, `base`, `cwd`, `ports`, `sandbox`, `keyRefs`) plus a workerd-owned `worktree:` map, per wolf `{root, autosquash}` (decision 0031). It is the only place that names which key slots the machine holds (`keyRefs`: slot to where, never a value). `worktreeOf` is the one accessor F6 re-points.
- **Key mismatch.** `keys.ts`: when `pack.yaml` `keys` lists this machine for a slot and `keyRefs` does not name it, local.yaml wins and presence reports that slot `present: false` in the workerd entry's `keys[]` (existing field; no schema change). The hub compares the pack's expectation with that report to show the gap. A machine with no `keyRefs` is not reconciled.

### Wolf config generation and restarts

Not built on this branch (F12 task 4). `supervisor.ts` restarts wolves on crash and on `wolves.restart`; `generateWolfYaml` exists but is not wired into the supervisor, and there is no live-versus-restart key classifier. `pack/wolf-cwd.json` holds each wolf's working directory until `local.yaml` readers land.

### Outbox

Built (decision 0032). One workerd-owned queue (`outbox.ts`, `outbox-item.ts`, `outbox-flusher.ts`, `outbox-migrate.ts`, `outbox-routes.ts`) for four item types: `work`, `record`, `activity` and `contribution`.

- **Shape.** The F1c item `{id, type, enqueuedAt, seq, method, path, ifMatch?, body}`. `id` is the Idempotency-Key; order is `seq`. workerd's own fields (`wolf`, `attempts`, `lastError`, `nextAttemptAt`, `held`) sit beside it in the file and are never sent. `enqueue` validates against the contract schema, so settings and secrets are refused and never reach disk.
- **Replay.** In order, nothing overtakes a failed item. 2xx removes; 409 or 412 sets the item aside (held while the hub's needs-you card is pending, re-sent with the same key); other terminal 4xx rejects; errors, 5xx, 408 and 429 back off from 1 s to 5 min. The flusher owns work, record and activity; contributions ride the worker link with their own ack.
- **Routing table.** Items keep their `/v1` contract path on disk; `outbox-routes.ts` maps them to the route the hub serves today (work and Record go to `/v1/workapi/work`). Deleting a row flips an op to `/v1` once the hub serves it there.
- **Migration.** Files from the older queue are migrated on load; a file with no faithful mapping moves to `legacy/`, nothing is dropped.
- **Never queued.** Settings and secrets.

### Activity sender

Built (F12 task 6, `activity-feed.ts`; decision 0032, "Activity lane"). Off by default on both sides.

- wolfd (`activity-publisher.ts`) with `WOLFPACK_ACTIVITY_LANE=<kbOps>/activity/<wolf>` writes each durable event as `<id>.json`. Live-only verbs and any lane failure post straight to the hub as before.
- The same switch (`WORKERD_ACTIVITY_FEED=1` or `activityFeed: true`) makes the supervisor set `WOLFPACK_ACTIVITY_LANE=<kbOps>/activity/<wolf>` in each wolfd's env (`activityLaneRoot` on `Supervisor`); with the switch off the variable is not set.
- workerd (`WORKERD_ACTIVITY_FEED=1`) scans `<kbOps>/activity/<wolf>` every feed interval and enqueues an `activity` outbox item per file, oldest first, then deletes the file.
- Id scheme: the outbox id is `ActivityEvent.id`, generated once in wolfd (UUID) and written into the file, so it is the same across retries and restarts and is the Idempotency-Key. The flusher replays in order to `POST /v1/activity`.
- Open: the hub dedupes by that id only after F11; the real-hub test is skipped until then.

### Local work copy

Built (F12 task 7): `packages/workerd/src/work-copy.ts`; wolf side `extensions/wolfpack-memory/work-copy.ts`.

- **Sync.** OFF by default: `workCopy.enabled` or `WORKERD_WORK_COPY=1`. workerd polls the Work API reads the hub already serves to its machine token (`GET /v1/workapi/work`, then each item with `If-None-Match`; a 304 writes nothing). Scope is whatever the hub returns for that token. Interval `WORKERD_WORK_COPY_EVERY_MS` (default 60 s). The hub has no work stream yet, so it polls.
- **On disk.** `<configDir>/work-copy` (or `WORKERD_WORK_COPY_DIR`): `index.json` (`syncedAt`, id to etag) and `items/<id>.json`. Atomic writes; `syncedAt` moves only after a whole pass, and a failed pass keeps the old copy and its time.
- **Offline `task_query`.** `WorkClient` (`work-client.ts`) answers a GET the hub did not answer from the copy. `task_query` appends `(from local copy, N min old ...)`, plus `STALE` past `WORKERD_WORK_COPY_STALE_MS` (default 24 h). The `task_*` schemas are unchanged. Other task tools read through the same client, so they also see the copy offline.
- **Queued writes.** A PATCH to one item queued while the hub is unreachable records the copy's etag as `ifMatch`. The replay sends `If-Match` and `Wolfpack-Replay: 1`, so a stale one raises the hub's conflict card on `/v1/workapi`, never a silent overwrite. The workerd outbox carries `ifMatch` the same way (test: `work-copy.test.ts`).
- **Revision used.** The hub's per-item etag (`<epoch>.<revision>`) from the work read. F7 must still serve the same etag and the conflict card on `/v1/work/:id` (decision 0032, hub follow-ups); the copy reads then move to `/v1`.

### Offline auth and direct path

Built (decision 0034). `/direct/v1` in `proxy.ts` accepts the machine's local direct token (`X-Wolfpack-Direct-Token`) or a hub-signed `wpt1.` token in `Authorization: Bearer`. There is no 24-hour bearer window in workerd.

- **Verification needs no hub.** `signed-auth.ts` caches the hub's public key and pack id from `GET /v1/pack` in `<configDir>/signing-key.json` (public data, 0600), at start and every 10 minutes; a failed refresh keeps the cached key. The verifier is `@wolfpack/protocol/signed-token`; `exp` is strict, `iat` allows 60 s of skew, lifetime is at most 72 h.
- **Revoke lag offline** is the token lifetime; there is no revocation list.
- **Scopes.** owner everything; `machine:<id>` its own machine; `wolf:<name>@<id>` that wolf only; a device token may read, and write only the thread and card routes in `DEVICE_WRITE_ROUTES`.
- **KB mirror.** `GET /direct/v1/kb/domains` and `/direct/v1/kb/entries/:id?domain=` read the local mirror, read-only, for the domains this machine holds.

### Machine channel and bootstrap

Built (F12 task 9). Logs and restarts reach a machine through the machine command channel; the per-host agent is gone from the CLI and SDK, and there is no SSH. `commands.ts` handles `logs.fetch`, `wolves.restart`, `workerd.restart`, `key.set`, `key.remove` and `update.run`.

- `machine logs` and `machine status` go through the SDK's `createMachineOps`: `logs.fetch` as a hub machine command, wolf state from `GET /v1/wolves`. Follow polls the tail.
- An offline machine fails at once with `machine_offline` (exit 8). Nothing waits or queues.
- `machine add <name>` writes the machine into the pack and mints a pairing code; the CLI prints `curl -fsSL <hub>/v1/install | sh -s -- --hub <hub> --code <code>`. The hub serves that script (`GET /v1/install`, public) and the code is bound to `machine:<name>` (minted by an owner only); the script runs `workerd pair`. It does not install workerd itself yet (decision 0033). `machine add` refuses a plain-http public hub URL and asks for `--hub-url` when the CLI's hub is loopback or a socket. The CLI config's `hosts[*].apiKey` and `port` (the old per-host agent) are deprecated: nothing reads them; `address` and `ssh` remain only for the legacy `kb` SSH tool.
- `wolf add <name> <machine>` checks the machine is online, then writes the wolf into the pack. The paired machine starts it when it syncs the new pack revision; no command is sent, because `wolves.restart` only accepts wolves the machine already knows.
- Open: the CLI sends `rotate`, `update.apply` and `update.rollback` to `POST /v1/machines/:id/commands`; workerd's kinds for those are `key.*` and `update.run`. The hub maps the names (F5).

### Offline behaviour

Built and tested (`offline.acceptance.test.ts`, real in-process hub, temp dirs). With the hub stopped:

- the direct path serves a KB mirror entry to a hub-signed device token, verified from the cached key;
- `task_query` answers from the local work copy and says how old it is;
- the wolf's work client queues a note carrying the copy's etag; workerd's outbox holds a work update, a Record append, an activity event and a contribution, and nothing overtakes the head.

When the hub returns, they replay in order, once each, including after a lost ack on the first item; the wolf's queued note then replays once. Two cases are skipped in that file: activity dedupe after a lost ack on the real hub (F11), and the same writes on `/v1/work/:id` (F7). Contributions replay over the worker link (`contributions.link.test.ts`); the acceptance test uses a counting stand-in for that lane.

## Deferred

Not built here; each has an owner.

- **Pack sync, `local.yaml` merge, config generation and restart classes** (F12 tasks 3 and 4): not on this branch; see the two sections above.
- **Hub `/v1/work` gaps (F7).** `/v1/work/:id` raises no needs-you card on a stale `If-Match`, `POST /v1/work/:id/record` and batch `PATCH /v1/work` are 405, and a single `PATCH` is not deduped by key. The routing table sends these writes to `/v1/workapi` until then.
- **Activity dedupe (F11).** The hub stores a replayed activity batch twice until it dedupes by event id.
- **Console direct-path changes (F16/F17).** The console still carries the 24-hour bearer window and lacks `kb*` in its direct allowlist.
- **hubd adopting the shared verifier (F18).** hubd keeps its own copy; a shared test vector guards drift.
- **Installer fetching workerd.** `GET /v1/install` pairs a machine but does not install workerd (decision 0033).
- **`rotate` and `update.rollback`.** workerd answers `unsupported` and does not advertise them (decision 0033).
- **Work stream instead of poll.** The work copy polls the Work API reads because the hub has no work stream.
- **Presence `entries` removal (decision 0030).** The frame still carries `entries` for the Pack panel; whoever re-homes those facts removes the builder and sends `entries: []`.
- **Legacy removal (F18).** Legacy outbox routes, command-name aliases and host-scoped tokens go then.
