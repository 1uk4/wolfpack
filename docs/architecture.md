# Architecture overview

Read this first. It describes the current layout in about five minutes. Per-subsystem detail is in [architecture/](architecture/); rationale is in [architecture/decisions/](architecture/decisions/).

## The model

**Pack → machine → wolf → thread.**

- A *pack* is the set of wolves you run, with one shared knowledge base.
- A *machine* is a computer that runs wolves. The Mac app is a pack of one machine.
- A *wolf* is a long-lived agent with its own den (memory, files, config).
- A *thread* is one conversation. Kinds: `home`, `feature`, `subagent`, `process`.

## The processes

| Process | Package | Job |
|---|---|---|
| hubd | `packages/hubd` | The hub: work ledger, knowledge base, activity, presence, device pairing. Relays to machines. |
| workerd | `packages/workerd` | One per machine: links to the hub, proxies `/v1` to local wolves, keeps keys and the local work copy. |
| wolfd | `packages/wolfd` | One per wolf: hosts threads, subagents and the memory pipeline. Drives the turn engine. |
| console | `apps/console` | The web UI. Static export served by hubd. |
| desktop | `apps/desktop` | Electron shell for the Mac app. Starts hubd and serves the console. |
| wolfpack | `packages/cli` | The command line: `wolfpack doctor`, `wolfpack up`, and pack management. |

Every process speaks the same `/v1` HTTP and SSE API. Schemas live in `packages/protocol`; the typed SDK is `packages/client`. Streams resume with `Last-Event-ID`.

## How a turn flows

1. You send a message in the console. It goes to hubd, then through workerd to the wolf's wolfd.
2. wolfd runs a turn with `packages/engine`: model call, tools, guards.
3. Events stream back as SSE and the console renders them.
4. The memory extension (`packages/memory-extension`) observes the turn. `packages/memory` writes observations and folds them into den topics.
5. Useful topics are promoted to the knowledge base (`packages/kb-*`), which hubd owns.

## Package layers

Packages import only downward. `scripts/check-imports.mjs` enforces the order, and `pnpm check:imports` runs it.

1. Base: `work`, `usage`, `agents`.
2. `protocol`.
3. `kb-core`, `client`, `workspaces`.
4. `engine`.
5. `kb-store`.
6. `kb-read`.
7. `kb-curate`.
8. `memory`.
9. `prompts`.
10. Daemons: `hubd`, `wolfd`, `workerd`. One peer layer; they never import each other.
11. `cli`.
12. `devtools`.

Extensions (`memory-extension`, `telegram-extension`, `browser-extension`) plug into wolfd and are bundled by the CLI. Apps depend on packages; packages never import from `apps/*`.

## Other top-level folders

- `deploy/`: unit files and config for hosts. Only needed for [self-hosting](self-hosting.md).
- `packages/devtools`: repo tooling (`wolfpack run test`, PR prepare and release commands).
- `scripts/`: repo checks and release scripts. Rules for layout are in `packages/agents/standards/code-layout.md`.
- `install.sh`: installs from a clone. See [quickstart](quickstart.md).

## Deeper reading

- [workspaces.md](workspaces.md)
- [kb-design.md](kb-design.md)
- [architecture/memory.md](architecture/memory.md)
- [architecture/workerd.md](architecture/workerd.md)
- [architecture/thread.md](architecture/thread.md)
- [architecture/hub-relay.md](architecture/hub-relay.md)
- [architecture/sdk.md](architecture/sdk.md)
- [architecture/console.md](architecture/console.md)
