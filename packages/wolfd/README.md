# @wolfpack/wolfd

The wolf daemon: a durable process that hosts one wolf's threads, subagents, memory pipeline and HTTP/socket API, driving the turn engine from `@wolfpack/engine`.

## Place in the layers

Top group of daemons, with `hubd` and `workerd` as peers that never import each other (`PACKAGE_LAYERS` in `scripts/check-imports.mjs`; `packages/agents/standards/code-layout.md`). It imports `engine`, `memory`, `prompts`, `kb-*`, `workspaces`, `work`, `usage`, `protocol`, `agents`; `cli` and `devtools` sit above it. Inside the daemon (`src/wolfd/`): core, then the server router, then threads/children/cards/focus, then ports, then adapters; a lower layer never imports a higher one.

## Entry points

- `.`, `./memory`, `./wolfd`, `./sandbox` (see `package.json` `exports`).
- bin `wolfd` (`src/bin/wolfd.ts`).

## Topic folders (`src/`)

- `wolfd/` the daemon: `server.ts`, `routes/`, `threads/`, `children/` (subagents), `cards/`, `focus/`, `graduation/`, `context/`, `lifecycle/`, `activity/`, `watchdog/` (per-minute runaway watchdog and turn-end reap of tagged agent processes; scoped to its own wolfd by WOLFPACK_WOLFD; the CPU rule, cputime delta >= 90 % for 30 min, can kill a legitimate pinned process), `hub/`, `memory/`, `workspace/`, `ports/`, `adapters/`, `testing/`.
- `memory/` memory actions, events and plan cost, exported as `./memory`.
- `extensions/` wolf-side extensions (`ask`, wolf identity).
- `bin/` the `wolfd` executable.
- Top-level files: config, loader, plugins, crash guard, sweep host.

## Testing

`wolfpack run test -- run <files>`. Integration tests are `*.integration.test.ts`; the live test `src/wolfd/wolfd.subscription.live.test.ts` runs only in the release PR (`pnpm test:live`).

## Docs

`docs/architecture/thread.md`, `memory.md`, `knowledge.md`, `workspace.md`, `contract.md`, `reliability.md`.


## wolfd turn safety nets

**Stop keeps your messages.** Messages you send while a turn is running are queued as steers. If you click Stop (or the
stall watchdog aborts the turn) before they were placed, wolfd re-sends them after the abort settles, in order, as one
combined next message (attachments carried along). Messages the engine already placed are never re-sent, and internal
submits (subagent result deliveries) are not re-sent here: their own drain logic redelivers them. If the re-send itself
fails, an `error` event quotes the text and it is retried once.

**Stall watchdog.** A running turn with no engine event (model stream, message, tool or run event) for
`stallTimeoutMs` while no tool is executing gets an `error` thread event ("Turn stalled: no activity for Ns. Aborting
it.") and is aborted; queued owner messages then flow into the next turn and held subagent results are delivered.
Queued owner submissions and snapshots do not count as activity. Long-running tools never trip it.

- Default: 120000 ms (above the claude-stateless provider's own idle timeout, so it only fires if the provider itself is wedged).
- `0` disables it.
- Set with `WolfServerOptions.stallTimeoutMs` or the `WOLFPACK_STALL_TIMEOUT_MS` environment variable of wolfd.
