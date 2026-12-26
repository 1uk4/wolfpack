# 0041: `task_create` with several items creates them one call at a time

Status: accepted (work-wolfpack-21OnVFV, F14-3)

## Context

The v1 route `POST /v1/work` takes one item or an array. The legacy hub the SDK talks to today takes one item per call, and the SDK refuses the array form there (`work.create takes one item against today's hub`). `task_create` accepts `items` whose `partOf` can be `$0`, `$1`...: a reference to an earlier item of the same call.

## Decision

- `task_create` creates its items in order, one `work.create` call each, as it always did. The `$n` reference is resolved on the wolf: the id of the earlier created item replaces it before the next call.
- No array body is sent, so the tool works against both the legacy hub and the batch route. One reply line per item stays.
- The batch route is not used. A batch would make a failed middle item roll back its siblings, which the tool's "one reply line each" contract does not promise.

## Consequences

A hub outage midway leaves the earlier items created and the rest reported as failed, as before. If the hub's batch becomes the only create path, this decision is reopened.
