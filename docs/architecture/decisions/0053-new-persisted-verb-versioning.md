# 0053. A new persisted verb is versioned by dropping unknown verbs and a capability flag

Status: accepted (work-wolfpack-MfQN0Ui, feature work-wolfpack-wj8jsEO, F11; owner sign-off 3 Dec 2026).

## Context

`ACTIVITY_VERBS` is a closed enum, so an older hub drops a verb it does not know. Bumping the protocol version for every new persisted verb would be heavy.

## Decision

1. An older hub drops an unknown verb per event and keeps the rest of the batch. `parseActivityBatch` does this for events and `parseActivityRecordBatch` for records; a test pins that one unknown verb loses only itself.
2. A hub that persists a verb set advertises the capability `activity.persist.v1` in the pack (`ACTIVITY_PERSIST_CAPABILITY`, `PackCapabilitiesSchema`; the pack field itself is wired when a task needs it). A new persisted verb ships with `.v2`: machines hold it back until the hub advertises it.
3. The protocol version is not bumped.

## Consequences

Nothing is lost in a mixed-version pack except the new verb on an old hub, which the capability flag prevents machines from sending.
