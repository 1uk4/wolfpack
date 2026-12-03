# workerd: the per-machine daemon

Status: stub, opened by F12 (`work-wolfpack-Uf2EpVn`, task `work-wolfpack-1OcTxNI`). F12's tasks add an as-built section as each lands. Until then each section says what is not yet built.

workerd runs on every machine in the pack. It syncs the pack and generates each wolf's `wolf.yaml`, supervises the wolves on the machine, and reports presence over `/v1/link`. It keeps a durable outbox of writes, mirrors the KB and the work items locally, and serves the direct path. It also carries the machine command channel, which replaces the per-host agent. When the hub is down, workerd keeps the wolves running from local copies and queues writes for replay.

## Design

- [03. Pack, wolves, machines](../design/restructure/03-pack.md): `pack.yaml`, `local.yaml` and the generated `wolf.yaml` (section 2), presence frames (3), what restarts on a change (2).
- [13. Console](../design/restructure/13-console.md): the hub is preferred, not required (section 6); the single outbox, conflict cards, offline device tokens.
- [Reliability primitives](reliability.md): revisions, `If-Match`, `Idempotency-Key`, the outbox and replay as built by F4.
- [Pack, machines, wolves, presence, identity](pack.md): the hub side of the pack, presence and tokens.

## As built

### Presence

Not yet built (F12 task 2). Today the inventory reporter in `run.ts` and `wolfd-probe.ts` report wolf state separately from the link.

### Pack sync and local.yaml

Not yet built (F12 task 3). Today `pack/generate.ts` has a local-file reader, and `hub-config.ts` fetches without an ETag.

### Wolf config generation and restarts

Not yet built (F12 task 4). Today `supervisor.ts` restarts wolves on crash and on `wolves.restart`; `pack/wolf-cwd.json` holds each wolf's working directory until `local.yaml` readers land.

### Outbox

Not yet built (F12 task 5). Today `outbox.ts`, `outbox-item.ts` and `outbox-flusher.ts` hold the contributions queue with a local placeholder item shape. The F1c shapes are not yet used.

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

Not yet built (F12 task 8). Today `proxy.ts` serves `/direct/v1` and `direct-token.ts` checks the direct bearer; the signed offline token is not yet checked.

### Machine channel and bootstrap

Built (F12 task 9). Logs and restarts reach a machine through the machine command channel; the per-host agent is gone from the CLI and SDK, and there is no SSH. `commands.ts` handles `logs.fetch`, `wolves.restart`, `workerd.restart`, `key.set`, `key.remove` and `update.run`.

- `machine logs` and `machine status` go through the SDK's `createMachineOps`: `logs.fetch` as a hub machine command, wolf state from `GET /v1/wolves`. Follow polls the tail.
- An offline machine fails at once with `machine_offline` (exit 8). Nothing waits or queues.
- `machine add <name>` writes the machine into the pack and mints a pairing code; the CLI prints `curl -fsSL <hub>/v1/install | sh -s -- --hub <hub> --code <code>`. The hub serves that script (`GET /v1/install`, public) and the code is bound to `machine:<name>` (minted by an owner only); the script runs `workerd pair`. It does not install workerd itself yet (decision 0033). `machine add` refuses a plain-http public hub URL and asks for `--hub-url` when the CLI's hub is loopback or a socket. The CLI config's `hosts[*].apiKey` and `port` (the old per-host agent) are deprecated: nothing reads them; `address` and `ssh` remain only for the legacy `kb` SSH tool.
- `wolf add <name> <machine>` checks the machine is online, then writes the wolf into the pack. The paired machine starts it when it syncs the new pack revision; no command is sent, because `wolves.restart` only accepts wolves the machine already knows.
- Open: the CLI sends `rotate`, `update.apply` and `update.rollback` to `POST /v1/machines/:id/commands`; workerd's kinds for those are `key.*` and `update.run`. The hub maps the names (F5).

### Offline behaviour

Not yet built (F12 task 10). The acceptance check is: with the hub stopped, a wolf runs, reads the KB mirror and local work copy, and queues its writes; after the hub returns they replay once each.
