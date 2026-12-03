# Wolf tools

Status: stub for F14 (`work-wolfpack-UzlnjqV`). It states no behaviour yet; F14-6 rewrites it as built.

This page will describe how a wolf's tools reach the hub: the `task_*` tools, and the memory and usage tools, as thin wrappers over the `/v1` SDK (`@wolfpack/client`), called under the wolf's own per-wolf, per-machine token. The design lives in the restructure docs, which are frozen:

- [7. CLI](../design/restructure/07-cli.md): §2 (a wolf can do what the CLI can, within its token's scope), §6 (tokens) and §9 decision 5 (`task_*` tools become SDK wrappers).
- [2. Work item](../design/restructure/02-work-item.md): §1 (`schedule {at, minutes}`), §5 (start is assignee-only), §6 (batch writes) and §7 (the tool-to-route map).
- [14. Plan](../design/restructure/14-plan.md): F14 in the build plan.

The decisions F7 made that the wrappers sit on: [0065](decisions/0065-work-batch-in-memory-and-keyed-writes.md), [0067](decisions/0067-drop-bound-log-container-md-derived.md), [0068](decisions/0068-hold-is-assignee-start-and-record-caps-are-settings.md) and [0069](decisions/0069-typed-work-events-and-phase-rules.md).

Where F14's code deviates from the design docs, the reason is recorded in `docs/architecture/decisions/` in the range 0040-0044, and linked here: [0040](decisions/0040-focus-fallback-until-f13.md) (bound item: SDK focus, local fallback until F13), [0041](decisions/0041-task-create-loops-per-item.md) (`task_create` creates items one call at a time) [0042](decisions/0042-file-request-route-in-the-sdk.md) (filing an approval request is an SDK op) and [0043](decisions/0043-x-wolf-only-on-shared-token.md) (`X-Wolf` only on the shared token; a per-wolf token names the actor).
