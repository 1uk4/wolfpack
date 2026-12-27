# 0051. Messages waiting is counted at wolfd's submit entry and sent with the heartbeat

Status: accepted (work-wolfpack-MfQN0Ui, feature work-wolfpack-wj8jsEO, F11; owner sign-off 3 Dec 2026).

## Context

Thread nodes show messages waiting, the current step and the bound task. Only wolfd knows its submit queue; deriving it from the thread `queued` state undercounts.

## Decision

1. wolfd counts waiting messages per thread at its submit entry (F11 task 3 builds the counter) and sends the number with the heartbeat in the F12 presence `report` frame (decision 0030).
2. The thread entry of the frame gains three optional fields: `waiting` (count), `step` (a short label, at most 32 characters) and `task` (full work item id). No content, no titles. They are optional, so an older wolf still parses and an older hub strips them.
3. Nothing is sent when the feature is off.

## Consequences

The graph needs no hub-side queue knowledge. The wolfd runtime is touched in task 3, not in the contract.
