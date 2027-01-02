# @wolfpack/debug

The shape of the debug data recorded from a preview, shared by whatever writes and reads it.

Public entry (`@wolfpack/debug`): `parseRecord`, `parseRun`, `judgeRuns`, `compareRuns`, `renderReport`, `timelines`, `turns` and the types `DebugRecord`, `RunHeader`,
`Run`, `Verdict`. It imports nothing.

## Run file

One JSON line per fact. The first line is the run header, every later line a record.

- header: `{v, run, commit, dirty, build, load, loadEnd?, cpus, dataSize, conditions[], repeat}`
- record: `{v, t, src, kind, name, ms?, bytes?, trace?, ids?{thread,msg,seq,item}, tags?{route,stage}}`

`t` is epoch milliseconds, `src` is `console`, `hub` or `wolf`, `kind` is `span`, `count`, `event` or `sample`.
`parseRecord` refuses any other field and any value outside these shapes: `name` and `tags.stage` are up to 64 letters,
digits, `.`, `_` or `-`; `trace`, `ids.thread`, `ids.msg` and `ids.item` are up to 80 of those, `:`, `~` or `/`, starting with a
letter or digit; `route` is a pattern (`/v1/threads/:id`), never a URL. The shapes keep out prose and absolute paths, not every
short word: writers put only ids there. Message text, prompts, keys, environment and file contents are never recorded.

The header's `commit` and `dirty` describe the whole tree at run time; `tree` is a hash of the uncommitted changes, and runs
whose code differs, or cannot be told, are never judged together. `consoleExportCommit` and `consoleExportDirty` name what a
reused console export was built from. A run that fills 20 MB, or whose file was removed, says `recorder.dropped`: its verdicts are `not proven`.

## Hub records (throwaway stack only)

`node packages/devtools/src/debug/run.mjs [check|serve]` also records the hub into the same run:

- `request`: `ms` from dispatch to the response closing, `bytes` of the response body, `trace`, `ids.msg` (the request's Idempotency-Key), `ids.thread`, `tags.route`.
- `loop.delay.p99` and `loop.delay.max`: once a second, how late timers ran in the process that hosts the hub (the stack's proxy and `check`'s browser driver share it).

The hub puts the `trace` on its answer as `Server-Timing`, and the console's `request` span of the same call carries it too: join on `trace`.
`serve` gives the run at `<console url>/__debug/run`; `check` prints one joined submit as `read`.

## Wolf records (throwaway stack only)

The scripted wolf writes its own records to a file the stack adds to the same run. `ids.msg` is the submit's Idempotency-Key.

- `submit`: the wolf taking a message; `tags.stage` is the disposition (`started`, `steered`, `queued`).
- `wait`: one named wait in `tags.stage` (`work-item-open`, `before-turn`, `task-notice`, `engine-submit`, `queued-behind-turn`, `hub-read`, `hub-write`, `tool.<name>`). A hub call carries the hub's `trace`, and `ids.msg` only while the message was being taken. A hub call or tool made by a running turn carries no `ids.msg`; `ids.seq` is the turn number.
- `input.placed`, `input.resent`, `reply`: a message entering the transcript, re-sent after a Stop, and the turn (`tags.stage`) that took it. Messages with the same turn share one reply.
- `model.request`, `model.first-text`: one model request and its time to first text, by turn; `ids.seq` numbers the request.
- `input.model`: `ids.seq` is the first model request that carried the message, read from the inputs of the engine's run.
- `model.retry`, `model.compaction`: a retried request attempt, and a compaction starting.
- `sent.turn-start`, `sent.first-text`, `sent.turn-end.<reason>`: events put on the thread stream; `ids.seq` is the event id the console records too.

`check` prints one timeline per message as `timelines` and each turn's own waits as `turns`. A stage with `match: "id"` is linked by ids; `match: "order"` (the first text put on the stream) is the first one after that request began and before the next. `unsure` lists what happened in between that can make the order wrong (`retry`, `compaction`, `other-request`, `stop`): treat an `order` stage of such a message as not proven.
 `--queued n` sends a long message, queues n-1 more behind it and presses Stop.

A hub or wolf measurement is a file in `packages/devtools/src/debug/recorder/probes/` plus one line in its `index.ts`.
Product code only publishes on a `node:diagnostics_channel` channel (`wolfpack:hub.request`, `wolfpack:wolf.*`).

## The page

One page shows a run: its header, the conditions applied, the verdicts (failed, not proven, passed) with their numbers,
the starting limits, a timeline per message, every measurement and the raw records. `/__debug/report` gives the same as text.

```
http://127.0.0.1:<port>/__debug/page                           # an agent slot, or the throwaway stack (`serve`)
node packages/devtools/src/debug/run.mjs page <dir or files>...  # saved runs, on a free loopback port
```

It is served by the preview's collector, outside the console bundle, and drawn from whatever the run and the rules hold:
a new rule, condition or measurement appears without changing it (`src/page/`).

## Rules

```
node packages/devtools/src/debug/run.mjs check --size 1x --save <dir>    # one run; repeat three times
node packages/devtools/src/debug/run.mjs rules <dir or files>...          # verdicts, one JSON line each
node packages/devtools/src/debug/run.mjs rules <before> --after <after>   # both, refused if they cannot be compared
```

The limits are starting limits, all in `src/rules/limits.ts`: change a number there. Runs are grouped by data size; runs of one call must share build type, conditions and commit. Seven rules are judged per size; the
growth rule needs two sizes, which may differ in nothing else. A verdict is `pass`, `fail` or `not proven`: fewer than 3 runs, a
1-minute load at start or end of at least the CPU count, dropped records or missing data are always `not proven`, and so is
any rule's pass where the console, wolf or hub's regular samples are absent or stop for longer than recorded blocks explain
(idle also needs them across each quiet window). There is no overall score. `--save` adds three quiet windows (before work, idle, page told it is hidden) and waits for a quiet host.

A rule is a file in `packages/debug/src/rules/` plus one line in its `index.ts`. Today "send only what changed" and "waits are
named, needed, and overlap" cannot pass, and "after any fault the view equals the record" can pass or fail only for runs with
a fault condition.

The hub's `request` records carry the method in `tags.stage`; `response.unchanged` marks a GET answered with the same body as the
one before. The wolf records `cpu` and `memory.heap` every second, the console `memory.heap`.

## Reading a preview's run

An agent slot (`wolfpack run preview -- slot get <worktree>`) records its console:

```
curl -s http://127.0.0.1:<port>/__debug/run
```

The run lasts as long as the slot process. Run files stay on this machine, in `preview/debug/` of the wolfpack home directory.
Retention is applied only when a new run starts: it then removes runs older than 7 days and all but the newest 20, except those
of a process still running. Until then older files stay. The console side (`apps/console/src/shared/debug`) exists only under
`NEXT_PUBLIC_PREVIEW_DEBUG=1`, which the slot runner sets; `pnpm build:static` fails if any of it is in the bundle.
