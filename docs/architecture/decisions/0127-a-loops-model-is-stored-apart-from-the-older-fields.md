# 0127: A loop's model is stored apart from the older fields

Date: 2026-12-28. Status: Accepted (work-wolfpack-ik0WhkH).

## Context

A loop can pick its own model, and each run records the model it used (`model`, and `fallbackFrom` when the pick failed). Older releases read the loop block and the run history strictly: they drop a loop block with a key they do not know, and read a runs file they cannot as empty, then overwrite it.

## Decision

1. The pick is not part of the stored loop block. Beside the `work.loop` event it has its own `work.loop-model` event, and in the item file a `loopModel:` line beside `loop:`. An older release skips it and keeps the rest of the loop.
2. A run's `model` and `fallbackFrom` are not written to `<workId>.runs.json`. They go to `<workId>.run-models.json` beside it, by runId.
3. Rejected: a `model` key in the loop block and new fields in `runs.json`. An older release would drop the block or overwrite the history.

## Consequences

- A new loop key or run field needs the same treatment.
- Losing the label file loses the labels only. It is written first, so a crash between the two writes does not lose a run's model.
- An item file's `loop:` or `loopModel:` value that does not parse is dropped: the ledger fold is the truth.
- Removing a loop needs no pick event: the fold drops the pick with the block.
