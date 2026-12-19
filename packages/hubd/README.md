# hubd

hubd is the pack's hub: one HTTP server that holds the work ledger, the knowledge base, activity, presence and device pairing, and relays requests to the wolves on each machine (over the worker link). Consoles and wolves talk to it with device tokens.

## Run it

```
hubd serve        # the hub (TCP, or --socket behind a reverse proxy)
hubd dev          # a throwaway hub on a copy of the data
hubd work-server  # the Work API alone
hubd pair         # make a pairing code (--kind worker|console|browser, --owner, --signed)
hubd tokens       # list | revoke | owner
hubd export | import      # tar the hub's data out or in
hubd work-orphans | work-compact | kb-retire | rebuild   # maintenance
```

`hubd` with no arguments prints the usage. Flags are parsed in `src/cli/cli.ts`.

## Folders (src/)

| Folder | Holds |
|---|---|
| `server/` | `http`, the `router`, route modules in `routes/`, the `wire-*` factories that build each part, and `pages/` |
| `services/*` | domain logic, one folder per domain (work, kb, activity, registry, relay, ...) |
| `ports/` | the only code that should touch disk paths |
| `adapters/` | talks to outside systems (model catalog, sd_notify, ...) |
| `cli/` | the command entries |
| `testing/` | test helpers |

`server.ts` is a thin router: it wires services together and mounts the routes. Layer rules: routes call services; services never import `server/`; disk goes through `ports/`; no folder holds more than 25 source files (`pnpm check:sizes`, `pnpm check:imports`).

## Add a route

1. Add the name to `server/route-names.ts` (method and path map to a name).
2. Write the handler in a module under `server/routes/`.
3. Register it with the router (`register({ name: handler })`; a name registered twice throws).
4. If routing changed, regenerate the snapshot: `UPDATE_ROUTE_TABLE=1 wolfpack run test -- run packages/hubd/src/route-table.test.ts`, and review the diff of `route-table.snapshot.json`.

## Shutdown

`server/close-order.test.ts` pins the order in which the hub stops its parts. Change `close()` and that test together.

## More

- [Devices API](docs/devices-api.md)
- [Listening and Caddy](docs/listening-and-caddy.md)

Known gap: some services still use `fs` directly instead of `ports/`. Follow-up: work-wolfpack-Xh0dUUm.
