# 0052. New graph id prefixes, targets carry kind and bare id, Record ref is id plus revision

Status: accepted (work-wolfpack-MfQN0Ui, feature work-wolfpack-wj8jsEO, F11; owner sign-off 3 Dec 2026).

## Context

Clicking a graph node opens its history. The graph node id and the Activity `target` must join on the same ids. The console pulses depend on the ids `ent:`, `work:` and `den:`. Activity `ref` pointed at the Record, which is rewritten whole.

## Decision

1. Existing prefixes stay: `ent:` (KB entry), `work:` (work item), `den:` (den topic, `den:<wolf>:<topic>`). New: `mach:` (machine), `ws:` (workspace), `thr:` (thread), `dom:` (KB domain).
2. An Activity target carries `{kind, id}` with the bare id, and `target.kind` gains `machine` and `workspace`. `packGraphIdToActivityTarget` and `activityTargetToPackGraphId` (`graph.ts`) convert both ways. Den topics, wolves, the hub and the memory pipeline have no target kind and map to null; so does the `kb-section` target in the other direction.
3. A Record ref is `{itemId, revision}`: the work item's full id plus the revision the Record was written at (`ActivityRecordRefSchema`). Schema only; F7 supplies the revision.
4. The owner "answered" event is defined now (`ActivityAnsweredSchema`: verb `answered`, data `{threadId, cardId}`) and has no emitter until F13.

## Consequences

The pulses keep working. Older hubs drop events with the new target kinds per event (decision 0053).
