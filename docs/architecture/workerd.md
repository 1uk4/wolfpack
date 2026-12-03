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

Not yet built (F12 task 9). Today `commands.ts` handles `logs.fetch`, `wolves.restart`, `workerd.restart`, `key.set`, `key.remove` and `update.run`, and the per-host agent in `cli/src/agent-client.ts` still serves logs and restart over plain HTTP.

### Offline behaviour

Not yet built (F12 task 10). The acceptance check is: with the hub stopped, a wolf runs, reads the KB mirror and local work copy, and queues its writes; after the hub returns they replay once each.
