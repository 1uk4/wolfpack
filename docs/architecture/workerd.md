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

Not yet built (F12 task 6). Activity records are not yet sent through the outbox.

### Local work copy

Not yet built (F12 task 7). Today there is no local copy of work items; `kb-sync.ts` is the model for a mirror.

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
