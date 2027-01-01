# @wolfpack/debug

The shape of the debug data recorded from a preview, shared by whatever writes and reads it.

Public entry (`@wolfpack/debug`): `parseRecord` and the types `DebugRecord`, `RunHeader`. It imports nothing.

## Run file

One JSON line per fact. The first line is the run header, every later line a record.

- header: `{v, run, commit, dirty, build, load, dataSize, conditions[], repeat}`
- record: `{v, t, src, kind, name, ms?, bytes?, trace?, ids?{thread,msg,seq,item}, tags?{route,stage}}`

`t` is epoch milliseconds, `src` is `console`, `hub` or `wolf`, `kind` is `span`, `count`, `event` or `sample`.
`parseRecord` refuses any other field, and any value that could carry text: names, ids and stages are short tokens, and
`route` is a pattern (`/v1/threads/:id`), never a URL. Message text, prompts, keys, environment and file contents are never recorded.

## Hub records (throwaway stack only)

`node packages/devtools/src/debug/run.mjs [check|serve]` also records the hub into the same run:

- `request`: `ms` from dispatch to the response closing, `bytes` of the response body, `trace`, `ids.msg` (the request's Idempotency-Key), `ids.thread`, `tags.route`.
- `loop.delay.p99` and `loop.delay.max`: once a second, how late timers ran in the process that hosts the hub (the stack's proxy and `check`'s browser driver share it).

The hub puts the `trace` on its answer as `Server-Timing`, and the console's `request` span of the same call carries it too: join on `trace`.
`serve` gives the run at `<console url>/__debug/run`; `check` prints one joined submit as `read`.

A hub or wolf measurement is a file in `packages/devtools/src/debug/recorder/probes/` plus one line in its `index.ts`.
Product code only publishes on a `node:diagnostics_channel` channel (`wolfpack:hub.request`).

## Reading a preview's run

An agent slot (`wolfpack run preview -- slot get <worktree>`) records its console:

```
curl -s http://127.0.0.1:<port>/__debug/run
```

The run lasts as long as the slot process. Run files stay on this machine, in `preview/debug/` of the wolfpack home directory:
at most 20, none older than 7 days. The console side (`apps/console/src/shared/debug`) exists only under
`NEXT_PUBLIC_PREVIEW_DEBUG=1`, which the slot runner sets; `pnpm build:static` fails if any of it is in the bundle.
