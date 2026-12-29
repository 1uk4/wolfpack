# hubd

hubd is the pack's hub: one HTTP server that holds the work ledger, the knowledge base, activity, presence and device pairing, and relays requests to the wolves on each machine over the worker link. Consoles and wolves talk to it with device tokens.

## Where it sits

hubd is a daemon, a peer of `harness` and `workerd`. The daemons never import each other (`PACKAGE_LAYERS` in `scripts/check-imports.mjs`, enforced by `pnpm check:imports`). It imports the packages below it: `work`, `usage`, `protocol`, `client`, `engine`, `kb-core`, `kb-store`, `kb-read`, `kb-curate`, `memory`.

Inside the daemon, layers import downward only (see `packages/agents/standards/code-layout.md`): core and `server/` (router and routes), then `services/`, then `ports/`, then `adapters/`. A lower layer never imports a higher one.

## Entry points

- `package.json` `exports`: `.` (`dist/index.js`) and `./cli` (`dist/cli/cli.js`).
- `bin`: `hubd` (`dist/cli/cli.js`). With no arguments it prints the usage; flags are parsed in `src/cli/cli.ts`.

```
hubd serve        # the hub (TCP, or --socket behind a reverse proxy)
hubd dev          # a throwaway hub on a read-only copy of another hub's data
hubd work-server  # the Work API alone
hubd pair         # a pairing code (--kind worker|console|browser, --signed)
hubd tokens       # list | revoke | owner
hubd export | import                                  # tar the hub's data out or in
hubd work-orphans | work-compact | kb-retire | rebuild # maintenance
```

`rebuild preview|apply|restore|list` runs a KB section rebuild through the running hub (`src/cli/rebuild-cli.ts`).

## Folders (src/)

| Folder | Holds |
|---|---|
| `server/` | `http`, `router`, `socket`, `static-host`, the `wire-*` factories that build each part, `routes/` (one module per area: work, kb, kb-graph, activity, auth, relay, pack, workspaces, updates, ...) and `pages/` (pair page, install script) |
| `services/` | domain logic, one folder per domain: `activity`, `auth`, `commands`, `contributions`, `curator`, `events`, `export`, `graduation`, `graph`, `health`, `kb`, `registry`, `relay`, `settings`, `updates`, `usage`, `work`, `workspaces` |
| `ports/` | the file ports: `durable-files`, `lane-files`, `pack-file`, `secret-files`, `sync-files`, `text-file`, `archive`, `layout` |
| `adapters/` | outside systems: model catalog, speech-to-text, signing key, tar, sd_notify |
| `cli/` | command entries: `cli`, `rebuild-cli`, `work-server`, `snapshot` |
| `testing/` | test helpers |

`server.ts` wires the services and mounts the routes. `index.ts` is the public API.

## Storage

Services never touch the disk. `pnpm lint` (rule `wp/boundaries`, entry `hubd-services-no-disk`) fails if any service imports `node:fs` or `writeFileAtomic`; all reads and writes go through `ports/`. `ports/layout.ts` holds the data-dir layout.

## Add a route

1. Add the name to `server/route-names.ts`.
2. Write the handler in a module under `server/routes/`.
3. Register it with the router (`register({ name: handler })`; a name registered twice throws).
4. Regenerate the snapshot if routing changed: `UPDATE_ROUTE_TABLE=1 wolfpack run test -- run packages/hubd/src/route-table.test.ts`, and review the diff of `src/route-table.snapshot.json`.

`server/close-order.test.ts` pins the order in which the hub stops its parts; change `close()` and that test together.

## Test

```
wolfpack run test -- run packages/hubd/src/<file>.test.ts
wolfpack run test -- related packages/hubd/src/<changed file>
```

Unit tests sit beside the code. Integration tests (`*.integration.test.ts`, e.g. `cli/work-server`, `services/kb`, `services/auth`, `services/registry`) start a real hub on a temp data dir. Never run vitest directly.

## More

- [Devices API](docs/devices-api.md)
- [Listening and Caddy](docs/listening-and-caddy.md)
- [Hub relay](../../docs/architecture/hub-relay.md), [Work hub](../../docs/architecture/work-hub.md)
- [Deploy runbook](../../deploy/hubd/RUNBOOK.md)
