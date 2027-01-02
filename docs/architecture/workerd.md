# workerd: the per-machine daemon

Status: as built by F12 (`work-wolfpack-Uf2EpVn`). Each section below says what exists; what is left for later is listed under Deferred.

workerd runs on every machine in the pack. It syncs the pack and generates each wolf's `wolf.yaml`, supervises the wolves on the machine, and reports presence over `/v1/link`. It keeps a durable outbox of writes, mirrors the KB and the work items locally, and serves the direct path. It also carries the machine command channel, which replaces the per-host agent. When the hub is down, workerd keeps the wolves running from local copies and queues writes for replay.

## Design

- [Reliability primitives](reliability.md): revisions, `If-Match`, `Idempotency-Key`, the outbox and replay as built by F4.
- [Pack, machines, wolves, presence, identity](pack.md): the hub side of the pack, presence and tokens.

## As built

### Host and Origin on the local /v1

workerd and wolfd check both on every request, `/healthz` and event streams included, and answer 403 before a route runs (`localRequestRefusal` in `@wolfpack/client/node`).

- **Host** (TCP) must be `localhost`, `127.0.0.1`, `[::1]`, workerd's `--host`, or the address the request connected to. Over a unix socket it is not checked.
- **Sec-Fetch-Site**, when the browser sends it, must be `same-origin` or `none`. It then decides alone, because a local preview proxy changes Host but not Origin.
- **Origin**, when there is no Sec-Fetch-Site, must be absent or equal Host, port included. `null` is refused.
- A preview slot applies the same rule, and also lets a link on any page open its console (a top-level page load outside the API).
- Another name for the machine (a DNS name for the `--host` address) is refused, and so is a proxy that puts its own name in front.
- The hub relay drops the browser's Origin and Sec-Fetch-Site, and workerd drops the Origin before forwarding to wolfd.
- The local console proxy (`wolfpack up`, the preview) binds loopback and accepts loopback names only.

### Presence

Built (decision 0030). One presence reporter (`presence.ts`) probes each wolfd (`/healthz`, as `proxy.ts` does); a wolfd that does not answer is offline with no threads. It sends one `report` frame over `/v1/link`: on welcome (when the welcome advertises `inventory`), when a wolf is added or removed, about a second after a wolf changes state, and every 30 s (`presenceEveryMs`). `machine` is not in the frame; the hub takes it from `hello`. `threads` stays empty until thread focus arrives (F13). The frame still carries `entries` (versions, key presence, update state) for the Pack panel; see Deferred. The separate inventory reporter is gone.

### Pack sync and local.yaml

Built (F12 task 3, `work-wolfpack-nDYafMa`; code in `packages/workerd/src/pack/`).

- **Fetch.** `sync.ts` sends `GET /v1/pack` with `If-None-Match` set to the ETag it holds (decision 0015). A 304 returns `unchanged`: no body is read, nothing is written, nothing restarts. A new ETag parses the body, writes `<stateDir>/pack-cache.json` (atomic, 0600) and returns `changed`. A hub that cannot be reached returns `offline` with the cached pack, so a down or all-local hub behaves the same. A restarted workerd loads the cache and still sends the ETag.
- **Runtime.** `runtime.ts` polls every 60 s (`createPackRuntime`), holds the current pack, reads `local.yaml` fresh, and calls `onChange` only when the revision changed. `run.ts` starts it with the hub link, except in link-only mode (it supervises nothing, so there is nothing to generate or restart): no pack runtime there, and presence key facts come straight from the key file.
- **`local.yaml`** (`<stateDir>/local.yaml`, read only through `local.ts`): the protocol's `LocalFile` (`machine`, `base`, `cwd`, `ports`, `sandbox`, `keyRefs`) plus a workerd-owned `worktree:` map, per wolf `{root, autosquash}` (decision 0031). It is the only place that names which key slots the machine holds (`keyRefs`: slot to where, never a value). `worktreeOf` is the one accessor F6 re-points.
- **Key mismatch.** `keys.ts`: when `pack.yaml` `keys` lists this machine for a slot and `keyRefs` does not name it, local.yaml wins and presence reports that slot `present: false` in the workerd entry's `keys[]` (existing field; no schema change). The hub compares the pack's expectation with that report to show the gap. A machine with no `keyRefs` is not reconciled.

### Wolf config generation and restarts

Built (F12 task 4, `work-wolfpack-CTbdME3`; `pack/apply.ts`, `pack/changes.ts`, `Supervisor.applyPack`). **Off by default**: set `generateWolfYaml` (env `WORKERD_GENERATE_WOLF_YAML=1`), because it replaces hand-written `wolf.yaml` files.

- **When.** The pack runtime calls it on a new revision (and once after start for the pack already held, which writes files and restarts nothing). An unchanged revision never reaches it: no write, no restart.
- **Write.** For each supervised wolf the pack puts on this machine, `generateWolfYaml(pack, local, wolf, worktree)` is written atomically with a `# generated by workerd` header, only when the text differs. `local.yaml` must exist with `machine:` (else a log line and nothing applied).
- **Merge, not replace.** The generator owns the keys in `GENERATED_KEYS` (`pack/generate.ts`; `serve.port` is owned, `serve.socket` is not). Every other key of an existing `wolf.yaml` (`id`, `extensions`, `den`, ...) is kept, so a second identical generation is byte-identical and writes nothing. The worktree block is written as top-level `worktree: {root, autosquash}`; `workspaces:` stays the reads list. wolfd's `readWorkspacesConfig` reads `worktree:` first and still accepts the old `workspaces:` mapping.
- **Hand-written files.** Before the first rewrite the file's old `workspaces:` worktree mapping is imported once into `local.yaml` `worktree.<wolf>` (comments kept; later local.yaml wins), and the old file is kept as `wolf.yaml.hand-written` (its comments are not carried over to the rewritten file).
- **local.yaml edits.** The runtime polls `local.yaml` (5 s). An edit re-applies the current pack: files regenerate, nothing restarts (the same pack is on both sides of the classifier). A changed `cwd`, port or worktree applies at the wolf's next restart.
- **Restarts: the classifier is the table `CHANGE_RULES` in `changes.ts`**, compared per wolf between the previous and new revision:

| key | effect | value compared for a wolf |
|---|---|---|
| devices | live | `pack.devices` |
| budget | live | the wolf's `budget` |
| channels | live | `pack.channels` |
| roles | live | the wolf's `roles` |
| models | restart | `pack.models`, the wolf's `models` and `tiers` |
| plugins | restart | the wolf's plugin ids with their pack sources |
| runtime | restart | the wolf's `runtime` |
| persona | restart | the wolf's `persona` |
| reads, tools | restart | read at start (they land in the generated file) |

A restart goes through `Supervisor.restartWolf` (the `wolves.restart` path), for the wolves whose value changed only. A test pins that every pack wolf key has a row.

### Outbox

Built (decision 0032). One workerd-owned queue (`outbox.ts`, `outbox-item.ts`, `outbox-flusher.ts`, `outbox-routes.ts`) for four item types: `work`, `record`, `activity` and `contribution`.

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

Built (F12 task 7): `packages/work/src/copy/work-copy.ts`; wolf side `packages/memory-extension/work-copy.ts`.

- **Sync.** OFF by default: `workCopy.enabled` or `WORKERD_WORK_COPY=1`. workerd polls the Work API reads the hub already serves to its machine token (`GET /v1/workapi/work`, then each item with `If-None-Match`; a 304 writes nothing). Scope is whatever the hub returns for that token. Interval `WORKERD_WORK_COPY_EVERY_MS` (default 60 s). The hub has no work stream yet, so it polls.
- **On disk.** `<configDir>/work-copy` (or `WORKERD_WORK_COPY_DIR`): `index.json` (`syncedAt`, id to etag) and `items/<id>.json`. Atomic writes; `syncedAt` moves only after a whole pass, and a failed pass keeps the old copy and its time.
- **Offline `task_query`.** `WorkClient` (`work-client.ts`) answers a GET the hub did not answer from the copy. `task_query` appends `(from local copy, N min old ...)`, plus `STALE` past `WORKERD_WORK_COPY_STALE_MS` (default 24 h). The `task_*` schemas are unchanged. Other task tools read through the same client, so they also see the copy offline.
- **Queued writes.** A PATCH to one item queued while the hub is unreachable records the copy's etag as `ifMatch`. The replay sends `If-Match` and `Wolfpack-Replay: 1`, so a stale one raises the hub's conflict card on `/v1/workapi`, never a silent overwrite. The workerd outbox carries `ifMatch` the same way (test: `work-copy.test.ts`).
- **Revision used.** The hub's per-item etag (`<epoch>.<revision>`) from the work read. F7 must still serve the same etag and the conflict card on `/v1/work/:id` (decision 0032, hub follow-ups); the copy reads then move to `/v1`.

### Offline auth and direct path

Built (decision 0034). `/direct/v1` in `proxy.ts` accepts the machine's local direct token (`X-Wolfpack-Direct-Token`) or a hub-signed `wpt1.` token in `Authorization: Bearer`. There is no 24-hour bearer window in workerd.

- **Verification needs no hub.** `signed-auth.ts` caches the hub's public key and pack id from `GET /v1/pack` in `<configDir>/signing-key.json` (public data, 0600), at start and every 10 minutes; a failed refresh keeps the cached key. The verifier is `@wolfpack/protocol/signed-token`; `exp` is strict, `iat` allows 60 s of skew, lifetime is at most 72 h.
- **Revoke lag offline** is the token lifetime; there is no revocation list.
- **Scopes.** owner everything; `machine:<id>` reads on its own machine; `wolf:<name>@<id>` reads of that wolf; a device token may read, and write only the thread and card routes in `DEVICE_WRITE_ROUTES`. Some writes are the owner's alone (below).
- **KB mirror.** `GET /direct/v1/kb/domains` and `/direct/v1/kb/entries/:id?domain=` read the local mirror, read-only, for the domains this machine holds.

### Owner-only writes

On the direct path, these routes (`OWNER_WRITE_ROUTES` in `signed-auth.ts`) refuse every signed token except an owner's with 403, the wolf's own token included. The local direct token is not a signed token and passes.

- `PUT` and `DELETE /v1/wolves/:name/skills/:id`
- `PUT` and `DELETE /v1/wolves/:name/prompts/:id`
- `PUT /v1/wolves/:name/settings`
- `PATCH /v1/wolves/:name/memory/settings`
- `POST /v1/wolves/:name/settings/reveal` and `.../settings/restart`

This rule covers `/direct/v1` only. workerd's plain `/v1` and wolfd's own `/v1` (unix socket, or a loopback TCP port) check no token. So any process of the same user on the machine, wolves included, can still make these writes. A loopback TCP port does not tell users apart either, so on the TCP side this is not limited to that user. workerd listens on `127.0.0.1` by default; a `--host` outside loopback exposes its unauthenticated `/v1` to whoever can reach that address. The hub relay also uses plain `/v1` over loopback; for relayed writes the hub, not this list, decides who may make them (see `packages/workerd/src/router/relay.ts`).

### Machine channel and bootstrap

Built (F12 task 9). Logs and restarts reach a machine through the machine command channel; the per-host agent is gone from the CLI and SDK, and there is no SSH. `commands.ts` handles `logs.fetch`, `wolves.restart`, `workerd.restart`, `key.set`, `key.remove`, `update.run` and `update.rollback`. With a subscription file configured it also handles `subscription.get` and `subscription.set` (the console's per-machine update channel and auto switch); workerd writes `subscription.json` (`/var/lib/wolfpack-subscription/`, or `WOLFPACK_SUBSCRIPTION_FILE`) for the updater (work-wolfpack-j5cXJoQ).

- `machine logs` and `machine status` go through the SDK's `createMachineOps`: `logs.fetch` as a hub machine command, wolf state from `GET /v1/wolves`. Follow polls the tail.
- An offline machine fails at once with `machine_offline` (exit 8). Nothing waits or queues.
- `machine add <name>` writes the machine into the pack and mints a pairing code; the CLI prints `curl -fsSL <hub>/v1/install | sh -s -- --hub <hub> --code <code>`. The hub serves that script (`GET /v1/install`, public) and the code is bound to `machine:<name>` (minted by an owner only); the script runs `workerd pair`. It does not install workerd itself yet (decision 0033). `machine add` refuses a plain-http public hub URL and asks for `--hub-url` when the CLI's hub is loopback or a socket. The CLI config's `hosts[*].apiKey` and `port` (the old per-host agent) are deprecated: nothing reads them; `address` and `ssh` remain only for the legacy `kb` SSH tool.
- `wolf add <name> [--machine <m>] [--domain <d>] [--model <id>]` checks the machine is online (default: this machine, the local workerd's hub.json host id), then writes the wolf into the pack (`POST /v1/wolves` with `domain` = a contributor role, `model` = the anthropic main tier, catalog-checked). The paired machine's workerd sees the new revision and, for a pack wolf of its machine with no directory, creates `<wolvesDir>/<name>/` (generated wolf.yaml, `models.json` with `transport: api`, `workspace/`) and starts it itself through its supervisor (`pack-apply.ts` `provision`; works in a user-level install, no per-wolf unit). No command is sent. A link-only workerd does none of this.
- Open: the CLI sends `rotate`, `update.run` and `update.rollback` to `POST /v1/machines/:id/commands`; workerd's kinds for `rotate` are `key.*`. The hub maps the names (F5).

### Offline behaviour

Built and tested (`offline.acceptance.test.ts`, real in-process hub, temp dirs). The pack runtime is checked there too: with the hub down it keeps the cached pack, and a 304 afterwards writes nothing and restarts nothing. With the hub stopped:

- the direct path serves a KB mirror entry to a hub-signed device token, verified from the cached key;
- `task_query` answers from the local work copy and says how old it is;
- the wolf's work client queues a note carrying the copy's etag; workerd's outbox holds a work update, a Record append, an activity event and a contribution, and nothing overtakes the head.

When the hub returns, they replay in order, once each, including after a lost ack on the first item; the wolf's queued note then replays once. Two cases are skipped in that file: activity dedupe after a lost ack on the real hub (F11), and the same writes on `/v1/work/:id` (F7). Contributions replay over the worker link (`contributions.link.test.ts`); the acceptance test uses a counting stand-in for that lane.

## Switches

Everything that changes what a machine does today is OFF by default:

- **wolf.yaml generation**: `generateWolfYaml` run option or `WORKERD_GENERATE_WOLF_YAML=1` (it replaces hand-written files; the old one is kept as `wolf.yaml.hand-written`).
- **Local work copy**: `workCopy.enabled` or `WORKERD_WORK_COPY=1`.
- **Activity feed**: `activityFeed: true` or `WORKERD_ACTIVITY_FEED=1`.

Pack sync itself only reads and caches; it restarts nothing unless generation is on.

Every switch is read from the run option `env` (default `process.env`), never from `process.env` directly. An empty `WORKERD_WORK_COPY_DIR` falls back to `<configDir>/work-copy`.

**Link-only mode** (`WORKERD_LINK_ONLY=1`) supervises and spawns nothing. It also starts no pack runtime and no activity feed, whatever the switches say (there is no wolfd to write a lane). The contribution feed stays off unless `WORKERD_FEED=1`. A queued contribution with no wolf name is never sent on the link (no `wolf: ""` frame): it stays in the outbox and the skip is logged once.

## Deferred

Not built here; each has an owner.

- **Hub `/v1/work` gaps (F7).** `/v1/work/:id` raises no needs-you card on a stale `If-Match`, `POST /v1/work/:id/record` and batch `PATCH /v1/work` are 405, and a single `PATCH` is not deduped by key. The routing table sends these writes to `/v1/workapi` until then.
- **Activity dedupe.** Done by F11: the hub dedupes persisted activity by event id (see [graph-activity.md](graph-activity.md)); the real-hub test is live.
- **Console direct-path changes (F16/F17).** The console still carries the 24-hour bearer window and lacks `kb*` in its direct allowlist.
- **hubd adopting the shared verifier (F18).** hubd keeps its own copy; a shared test vector guards drift.
- **Installer fetching workerd.** `GET /v1/install` pairs a machine but does not install workerd (decision 0033).
- **`rotate` and `update.rollback`.** workerd answers `unsupported` and does not advertise them (decision 0033).
- **Work stream instead of poll.** The work copy polls the Work API reads because the hub has no work stream.
- **Presence `entries` removal (decision 0030).** The frame still carries `entries` for the Pack panel; whoever re-homes those facts removes the builder and sends `entries: []`.
- **Legacy removal (F18).** Legacy outbox routes, command-name aliases and host-scoped tokens go then.
