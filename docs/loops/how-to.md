# Loops: how-to

A loop is a work item with a `loop` block. On its schedule the hub starts a run: the assignee wolf works the item's `## Prompt` in its own thread, without touching its home thread or a running turn.

## The loop block

| Field | Meaning |
|---|---|
| `repeat` | 5-field cron, evaluated in the `timezone` of `pack.yaml` (an IANA name such as `Europe/London`; missing or not a valid IANA name: the hub host zone, with one log line) |
| `whenBusy` | `wait` (run when the wolf is idle) or `parallel` |
| `ifOffline` | `skip` or `retry` while the wolf's machine is offline |
| `enabled` | on or off |
| `dropAfterMinutes` | optional: a waiting or retrying run gives up after this long or at the next occurrence, whichever comes first (recorded as skipped); without it, only the next occurrence applies |
| `model` | optional `{provider, id}`: the model this loop runs on; absent means the wolf's default (its `main` tier) |

Editing `repeat` to fire sooner pulls `scheduledFor` forward, so a later manual `schedule.at` on a loop is overridden; use `enabled: false` to pause.

Other item fields: `assignee` is the wolf, `durationMinutes` the time cap per run, `title` the loop's name. Only the owner writes the loop block.

## Model

- Pick a model in the loop editor, the new loop wizard or "Make it a loop". Without a pick the loop follows the wolf's default, also when that changes.
- The pick applies to the loop's own thread, not to sub-agents it starts.
- If the picked model is unavailable, the run goes to the default. If it fails before it replies or calls a tool, the run is sent once more on the default, under the same time cap. A pick that is the default is not retried. Run history then says so, for example "Opus 5 failed, used the default Sonnet 5".
- Over the API, a `loop` PATCH without `model` keeps the pick and `"model": null` clears it. A picked model is not checked against the wolf's models when saved.
- Run history names the model of each run that started on an updated wolf; a skipped run has none. It is the model asked for: if a provider answers with another model by itself, history still shows the one asked for.

### Updating to a release with loop models

1. Update and reload every console first. An older console cannot load the Loops page once any loop has a pick, nor the run history of a loop once a run in it names a model.
2. Update the hub, then the wolves.
3. Pick models only when all of them are updated. An older wolf cannot read a loop that has a pick, so that loop does not run there.

Rolling back the hub keeps every loop with its schedule and on/off state. Picks and run models are hidden while the older hub runs, loops run on the default, and both come back with the newer hub.

## Results

- `lastRun` holds the status (ok, failed, skipped) and a summary of at most 140 characters.
- Each finished run adds one line to the item's Record, linking the run thread.
- A reply with a `NEEDS-YOU: <reason>` line puts the loop in Needs-you; a clean ok run clears it.
- Run now: `POST /v1/work/:id/loop/run` (owner only).
- You can reply in a finished run: open it from the chat menu, the Loops page or Needs you and type. The same thread continues; the run's result, its Record line and the schedule stay as they were, and the next run starts fresh. Only your message continues it.
- Retention: the last 50 run threads per loop are kept. Runs you replied to are kept as well. The limit is not configurable yet. `lastRun` and the Record lines stay.

## Creating one over the API

`POST /v1/work` cannot carry the prompt, and an enabled loop needs one, so go in order: create the item, then PATCH `body` (with a `## Prompt` section), PATCH `schedule` (`{at, minutes}` sets the time cap), then PATCH `loop`. See `examples/ci-pr-digest.md`.

## Local end-to-end run

`packages/devtools/scripts/loops-e2e.sh` starts a throwaway hub and workerd under `/tmp/loop-e2e` (private HOME, ports 7161 and 7162), runs the example digest once and checks the result. It is manual: not CI, not a live test.

```sh
GH_TOKEN=<read-only fine-grained token> \
E2E_PLUGINS_DIR=<dir containing subscription-bridge/> \
E2E_PLUGIN_ENV=<env file with CLAUDE_CODE_OAUTH_TOKEN> \
  packages/devtools/scripts/loops-e2e.sh [--cron]
```

- `GH_TOKEN` is optional. Without it the wolf must report that it could not reach GitHub.
- The plug-in gives the test wolf the same transport as a real wolf (`claude-subscription`, haiku). Only the token line is read from the env file; it is never printed.
- One bounded wait (10 minutes, `LOOP_E2E_WAIT_SECONDS`). `--cron` also runs an every-minute schedule once, then disables it and checks that nothing else runs.
- `LOOP_E2E_REPO` (required with `GH_TOKEN`; otherwise a placeholder repo) replaces `<owner>/<repo>` in the example prompt.
- The script refuses to start if either port is already bound, and warns if anything still matches `/tmp/loop-e2e` when it exits.
- `CLAUDE_CONFIG_DIR` is your real Claude config dir (the subscription login); the test wolf can write session files there.
- The test wolf is idle, so `whenBusy: wait` against a busy home turn is covered by the unit tests, not this script. The home-thread check compares thread and message counts before and after, and fails if either snapshot is empty or malformed.
- The script stops everything it started when it exits.
