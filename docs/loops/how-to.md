# Loops: how-to

A loop is a work item with a `loop` block. On its schedule the hub starts a run: the assignee wolf works the item's `## Prompt` in its own thread, without touching its home thread or a running turn.

## The loop block

| Field | Meaning |
|---|---|
| `repeat` | 5-field cron, evaluated in the `timezone` of `pack.yaml` (an IANA name such as `Europe/London`; missing: the hub host zone) |
| `whenBusy` | `wait` (run when the wolf is idle) or `parallel` |
| `ifOffline` | `skip` or `retry` while the wolf's machine is offline |
| `enabled` | on or off |
| `dropAfterMinutes` | optional: a waiting or retrying run gives up after this long, else at the next occurrence (recorded as skipped) |

Other item fields: `assignee` is the wolf, `durationMinutes` the time cap per run, `title` the loop's name. Only the owner writes the loop block.

## Results

- `lastRun` holds the status (ok, failed, skipped) and a summary of at most 140 characters.
- Each finished run adds one line to the item's Record, linking the run thread.
- A reply with a `NEEDS-YOU: <reason>` line puts the loop in Needs-you; a clean ok run clears it.
- Run now: `POST /v1/work/:id/loop/run` (owner only).
- Retention: the last 50 run threads per loop are kept. The limit is not configurable yet. `lastRun` and the Record lines stay.

## Creating one over the API

`POST /v1/work` cannot carry the prompt, and an enabled loop needs one, so go in order: create the item, then PATCH `body` (with a `## Prompt` section), PATCH `schedule` (`{at, minutes}` sets the time cap), then PATCH `loop`. See `examples/ci-pr-digest.md`.

## Local end-to-end run

`scripts/loops-e2e.sh` starts a throwaway hub and workerd under `/tmp/loop-e2e` (private HOME, ports 7161 and 7162), runs the example digest once and checks the result. It is manual: not CI, not a live test.

```sh
GH_TOKEN=<read-only fine-grained token> \
E2E_PLUGINS_DIR=<dir containing subscription-bridge/> \
E2E_PLUGIN_ENV=<env file with CLAUDE_CODE_OAUTH_TOKEN> \
  scripts/loops-e2e.sh [--cron]
```

- `GH_TOKEN` is optional. Without it the wolf must report that it could not reach GitHub.
- The plug-in gives the test wolf the same transport as a real wolf (`claude-subscription`, haiku). Only the token line is read from the env file; it is never printed.
- One bounded wait (10 minutes, `LOOP_E2E_WAIT_SECONDS`). `--cron` also runs an every-minute schedule once, then disables it and checks that nothing else runs.
- The script stops everything it started when it exits.
