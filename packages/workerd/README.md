# @wolfpack/workerd

The per-machine daemon. It keeps the machine's link to the hub, proxies `/v1` to local wolves, relays hub requests, runs the outbox, applies pack changes and updates, and manages the local work copy and keys.

## Place in the layers

In the daemon group of `PACKAGE_LAYERS` (`scripts/check-imports.mjs`) with `hubd` and `harness`; the three must not import each other (`layers.test.ts` and `no-harness-import.test.ts` check this). It imports `client`, `engine`, `kb-curate`, `kb-read`, `kb-store`, `protocol`, `usage`, `work` and `workspaces`; `hubd` is a dev dependency for integration rigs. Imported by `cli` and the desktop app. Rules: `packages/agents/standards/code-layout.md`.

## Entry points

`.` (library) and the `workerd` binary (`src/bin/workerd.ts`).

## Topic folders

- `src/core/`: argument parsing and the run loop.
- `src/ports/`: interfaces the core depends on (outbox, work server, key handler).
- `src/adapters/`: implementations: hub link, sockets, registry, machine key, work-server process, config readers.
- `src/router/`: request routing: proxy, relay, commands, signed and direct auth.
- `src/services/`: outbox, activity feed, pack apply/generate/keys, host and Mac updates, instances, key store.
- `src/testing/`: test helpers.

## Tests

`wolfpack run test -- run packages/workerd/src/<file>.test.ts`; `*.integration.test.ts` files start real processes. Design: [docs/architecture/workerd.md](../../docs/architecture/workerd.md), [docs/architecture/hub-relay.md](../../docs/architecture/hub-relay.md), [docs/architecture/pack.md](../../docs/architecture/pack.md).
