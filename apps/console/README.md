# Wolfpack Console

The control plane for wolfpack agents: a Next.js app that is built as a static export and runs in the browser, on a phone, or inside the Electron desktop app ([`apps/desktop`](../desktop)). It talks to a hub (or directly to a wolf) through `@wolfpack/client` and `@wolfpack/protocol`.

## Layout

- `src/shared`: transport, query layer, thread and chat state, UI primitives, keyboard registry.
- `src/systems`: feature areas (chat, memory, knowledge, work, settings, graph and others). A system imports only itself and `src/shared`.
- `static-shell/`: the Next app that mounts the systems and produces `static-shell/out`.
- `scripts/`: test runner, UI guard, 390px smoke check. The console's lint rules are in `packages/lint-rules/src/console/`.

## Develop

```sh
pnpm dev          # next dev static-shell, http://localhost:3000
pnpm build        # next build static-shell
pnpm build:static # build the workspace packages, then the static export
pnpm lint         # oxlint, whole repo (run from any folder)
pnpm typecheck
pnpm test         # whole suite (CI); agents use `wolfpack run test`
```

Agents run console tests only as `wolfpack run test -- run apps/console/src/<file>`. More docs: the repo-root [`docs/`](../../docs), [`docs/keyboard.md`](docs/keyboard.md) for shortcuts, [`docs/desktop-release.md`](docs/desktop-release.md) for desktop builds.

## Hub relay mode (default with a hub)

With `WOLFPACK_HUB_URL` set (plus a token: `WOLFPACK_HUB_TOKEN`, or the browser's paired token) and no `WOLFPACK_API_URL`, the console uses relay mode: chat, streams, memory, KB and work all go through the hub, which tunnels wolf requests to the wolf's host. An unpaired browser gets the hub-auth 401 and is sent to `/pair`. `WOLFPACK_HUB_RELAY=0` turns relay off; `WOLFPACK_HUB_RELAY=1` forces it even when `WOLFPACK_API_URL` is set. Direct mode (`WOLFPACK_API_URL`) is unchanged. Relay request bodies are capped at 2 MB. See `packages/protocol/README.md` (Console relay).

Licensed AGPL-3.0 (see [LICENSE](../../LICENSE) and [NOTICE](../../NOTICE)).
