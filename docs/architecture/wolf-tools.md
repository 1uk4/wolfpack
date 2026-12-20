# Wolf tools

Status: as built after F14 (`work-wolfpack-UzlnjqV`).

This page describes how a wolf's tools reach the hub: the `task_*` tools and the memory tools go through the `/v1` SDK (`@wolfpack/client`), under the wolf's own Bearer token. It is the as-built view. The design lives in the restructure docs, which are frozen:

- [7. CLI](../design/restructure/07-cli.md): §2 (a wolf can do what the CLI can, within its token's scope), §6 (tokens) and §9 decision 5 (`task_*` tools become SDK wrappers).
- [2. Work item](../design/restructure/02-work-item.md): §1 (`schedule {at, minutes}`), §5 (start is assignee-only), §6 (batch writes) and §7 (the tool-to-route map).
- [14. Plan](../design/restructure/14-plan.md): F14 in the build plan.

The decisions F7 made that the wrappers sit on: [0065](decisions/0065-work-batch-in-memory-and-keyed-writes.md), [0067](decisions/0067-drop-bound-log-container-md-derived.md), [0068](decisions/0068-hold-is-assignee-start-and-record-caps-are-settings.md) and [0069](decisions/0069-typed-work-events-and-phase-rules.md).

Where F14's code deviates from the design docs, the reason is recorded in `docs/architecture/decisions/`: [0040](decisions/0040-focus-fallback-until-f13.md) (bound item: SDK focus, local fallback until F13), [0041](decisions/0041-task-create-loops-per-item.md) (`task_create` creates items one call at a time), [0042](decisions/0042-file-request-route-in-the-sdk.md) (filing an approval request is an SDK op), [0043](decisions/0043-x-wolf-only-on-shared-token.md) (`X-Wolf` only on the shared token; a per-wolf token names the actor) and [0044](decisions/0044-wolf-tokens-read-pack-wide-usage-and-kb-activity.md) (wolf tokens read usage and KB activity pack-wide). The token order itself is [0004](decisions/0004-token-order.md).

## The client

The `task_*` tools live in `extensions/wolfpack-memory/unified-tasks.ts` and call `WorkClient` (`work-client.ts`). Every `WorkClient` call is an SDK op (`createV1Client` from `@wolfpack/client`) under the wolf's Bearer token; no `task_*` tool uses `fetch` or `/v1/workapi`. The SDK adds `Authorization` and the client id (`wolf-tools/<package version>`); the turn's thread headers and the `Idempotency-Key` ride on the SDK's `fetch`.

- **Outbox.** `WorkClient` keeps a decorator around the SDK: when the hub is unreachable (connection error, timeout, 408, 429, or a 5xx that is not a typed read-only or permission refusal), a write is saved in `<den>/factory/work-outbox` and sent oldest first with its `Idempotency-Key`. The model is told the change is queued and not to retry. A refusal the hub typed (for example `not_assignee`, `log_full`) is an answer, not an outage: it is never queued, and it surfaces as a `WorkRefusedError` carrying the code, details and status.
- **Hub-targeted client.** Start, release and filing a request must reach the hub now. They go through the same client with the outbox bypassed (`start`, `release`, `fileRequest`), because a "queued" answer would persist nothing on the hub: these three are never queued offline, and fail at once when the hub cannot be reached. The target is `WOLFPACK_HUB_URL` with `WOLFPACK_HUB_TOKEN` when set (an explicit hub target, a shared token, so `X-Wolf` is sent), else the Work endpoint with the token and `X-Wolf` rule of `wolfWorkIdentity` (see The wolf token). Filing uses a longer timeout (five times the usual). A typed SDK failure of a filed request keeps its code in the text the wolf sees.
- **A path with no SDK op** (a caller bug, or a file queued by an older build for a route the SDK does not have, such as `/observations`) is a refusal, not an outage: it is never queued, and a queued file like that is moved to `rejected/` on replay with a log line instead of being retried forever. An SDK error with no HTTP status (for example a request the SDK refused locally) surfaces as a `WorkRefusedError` with status 0 and the SDK's code, not as a 400.
- **Reads** time out after 3 seconds, so binding self-detection never hangs a prompt.

## Tool-to-route map

| Tool | SDK op | Route |
|---|---|---|
| `task_query` | `work.list`, `work.get` | `GET /v1/work`, `GET /v1/work/:id` |
| `task_query {current}`, default-to-bound | `threads.getFocus` | `GET /v1/threads/:id/focus` |
| `task_bind` | `threads.setFocus` (best effort) | `PUT /v1/threads/:id/focus` |
| `task_unbind`, auto-unbind | `threads.clearFocus` (best effort) | `DELETE /v1/threads/:id/focus` |
| `task_claim` | `work.hold` | `PUT /v1/work/:id/hold` |
| `task_release` | `work.unhold` | `DELETE /v1/work/:id/hold` |
| `task_create` | `work.create`, once per item | `POST /v1/work` |
| `task_note` | `work.appendRecord` | `POST /v1/work/:id/record` |
| `task_update`, `task_stage`, `task_move`, `task_schedule`, `task_link`, `task_done` | `work.update` | `PATCH /v1/work/:id` |
| `task_graduate`, archiving through `task_stage` | `work.fileRequest` | `POST /v1/work/:id/requests` |

Behaviour worth knowing:

- **`task_claim` is assignee-only start.** It no longer assigns the caller. The assignee's item moves from a ready-phase stage to an active-phase stage. For anyone else the hub refuses with `not_assignee` and files an assign request for the owner; the tool reports the request id and changes nothing.
- **`task_note`** appends a Record line of kind `change` (text collapsed to one line, at most 240 characters, a unique id per note so a replay adds nothing but two notes never merge). The updated item is read back; if only that read fails, the note still counts.
- **`task_create`** creates its items in order, one call each; `partOf: "$0"` style references are resolved on the wolf to the id of the earlier item (0041). A feature's assignee that overrides the requested one comes back as `reassigned` and is reported.
- **`task_graduate`** only files a request (`kind: graduate`, with the distilled preview). Nothing in the tool approves or graduates. A request already open answers its id (409, `details.requestId`) and the tool says it was already open. Archiving through `task_stage` files `kind: archive` the same way.
- **`task_done`** is a stage patch to shipped; the multi-select card stays on the client.
- **Refusals** keep their plain text for the model (for example a closed Record), followed by the hub's own message.

## Tool schemas

The route-carried arguments of the tools are derived from the protocol, not copied. `taskToolSources()` (`packages/protocol/src/schema/work/task-tool-schema.ts`) turns the route schemas into JSON Schema property maps for five sources: create (`POST /v1/work`), one patch op (`PATCH /v1/work/:id`), the list query, the item id param and the focus `PUT` body. In `extensions/wolfpack-memory/tool-schema.ts`, the `ROUTE_FIELDS` table names, per tool and argument, which source field supplies the type, enum and format; `routeField` wraps it in `Type.Unsafe` and keeps the tool's own argument name and description. A test walks the table, so a protocol field that disappears fails it. `task_note`'s `text` comes from the record route's body (`POST /v1/work/:id/record`, `lines.[].text`; `[]` means an array's items), not from a patch op.

Arguments with no matching route field stay local: `task_query` kind, domain, depth, current and open; `task_move` `to`; `task_schedule` `scheduledFor` and `durationMinutes`; `task_done` confirm, bindNext and ids; `task_create` bind and items; `task_link` links and remove; `task_graduate` ids, named and reconcile; and the "default to the bound item" flags. They describe the tool's own behaviour, not a route field.

## Schedule

A schedule is `schedule {at, minutes}`: `at` is ISO 8601 with a zone offset, `minutes` the duration. A value with no zone is rejected by the protocol schema, and every former `scheduledFor` caller (hub write path, KB schema and ops, import, work server) uses this shape (legacy `{scheduledFor, durationMinutes}` still accepted and read until F18).

The wire now sends `schedule {at, minutes}`. A hub older than this branch does not know `at` and rejects it, so the hub and the wolves ship together (the restructure cutover); a wolf of this branch cannot schedule against an old hub.

`task_schedule` keeps its argument names. `scheduledFor` is either `YYYY-MM-DD HH:MM`, read as local time in the machine's zone (`TZ` when set, else the system zone), or an ISO value that carries its own zone. `schedule-at.ts` converts the local form to ISO with the offset in force at that wall time, settling across a daylight-saving change. A local date or time that does not exist (`2026-02-31 10:00`, hour 25) is refused with an error text, never rolled over; a time inside a daylight-saving gap (America/New_York `2027-03-14 02:30`) takes the offset in force after the change (`-04:00`). A zone-less ISO value gets an error text for the model. When `durationMinutes` is omitted the item's stored duration is kept (the tool reads the item first, because the hub sets 60 when `minutes` is absent), and 60 is used only when none is stored; passing no time unschedules (`null`).

## Focus

`resolveFocus` (`extensions/wolfpack-memory/focus.ts`) answers "the bound item" for the tools. With a conversation id it asks the SDK for the thread's focus; when the hub holds one, that is the binding. Fallback to the local binding file happens when the SDK answers `unavailable` (the focus routes belong to F13), the hub cannot be reached (timeout, 502, 503, 504, a failed fetch), or the hub holds no focus. Any other failure (401, 403, a malformed answer) is a real fault and is raised. Subagents and calls with no conversation id never ask the SDK.

Every bind and unbind (task_bind, creating with bind, move, ship, a graduation rebind, auto-unbind) also calls `mirrorFocus`, which sets or clears the SDK focus. It is best effort: the local binding is written first and a failure of the mirror is ignored, so the two can drift until F13 reconciles them (0040).

## The wolf token

`wolfToken(env)` (`packages/client/src/runtime/wolf-identity.ts`) picks the Bearer token, never from `wolf.yaml` or argv. First hit wins:

1. `WORK_ENDPOINT` and `WORK_TOKEN` both set: that explicit pair (a sandboxed wolf's local Work server must not receive the host's credential). `perWolf` is false.
2. The per-wolf credential: `$CREDENTIALS_DIRECTORY/wolfpack-token`, then the file named by `WOLFPACK_TOKEN_FILE`. `perWolf` is true.
3. `WORK_TOKEN` alone. `perWolf` is false.

`X-Wolf` is sent only when `perWolf` is false: on the shared host token it names the acting wolf (the hub checks it against the token's host); a per-wolf token already names the actor, so none is sent (0043). `wolfWorkIdentity` hands writers `wolf: null` for "send none". It is used by `WorkClient`, `workHub`, `HttpWorkRecordStore` and the consolidation store. The feature-note write in wolfd (`noteOnFeature`) appends a Record line under the same token. Per-wolf tokens are provisioned at the F18 cutover; until then the shared token and `X-Wolf` stay.

Where an explicit `WORK_ENDPOINT` and `WORK_TOKEN` pair exists, the per-wolf credential is not used and `X-Wolf` is still sent. So "the actor comes from the token" (spec task 4) holds only where the pair is absent and a per-wolf token is provisioned; on hosts with the explicit pair it is not yet met and completes at the F18 cutover. The hub-targeted calls (start, release, filing a request) follow the same rule through `wolfWorkIdentity`, except that a `WOLFPACK_HUB_URL` target keeps the shared token and `X-Wolf`.

## Scope

`packages/hubd/src/services/auth/scope-policy.ts` holds `WOLF_VERBS`: every non-public hub route has an entry, `allow` or `owner-only`.

- **owner-only** (a wolf token gets 403 `forbidden`, message `a wolf-scoped token cannot do this: <route> is owner-only`): approval decisions and the approval list, token issue and gate actions, device pairing codes and revocation, pack, machine, wolf, host, domain and subscription edits, workspace writes, the observation flush, KB direct writes and management (commit, section removal, rebuilds, settings, curation plan, retire, move, delete, restore), the machine command channel and key routes, settings, preferences and console presence.
- **allow**: work reads and writes (create, patch, batch, record, delete, hold, unhold, graduation requests), observations, filing approval requests, contributions, graduation status and preview, KB search, match, entries, graph and manifest reads, pack, machine, wolf and workspace reads, events, activity ingest and history, usage posts, and registry reads. `allow` only lets the token reach the handler: the handler still makes the wolf act as itself and keeps its own checks (assignee rules, domain checks).

The table only adds refusals; it never grants more than the route's `ROUTE_SCOPES` or handler check. Five pure reads the CLI exposes were widened to wolf tokens: usage, usage stats, KB history, KB activity and activity stats. A machine token still cannot read them: the route scope at dispatch is the only guard, and `hubd.scopes.test.ts` asserts a 403 for each of the five. A wolf token reads them pack-wide, without a per-domain grant filter ([0044](decisions/0044-wolf-tokens-read-pack-wide-usage-and-kb-activity.md)). The console uses an owner token and is unaffected.

A test in `hubd.scopes.test.ts` walks every non-public hub route and fails when one has no `WOLF_VERBS` entry (or the table names a route that does not exist).

## Memory and usage tools

- **`memory_consolidate`** reaches the hub through the SDK only: the work Record store used by consolidation is `HttpWorkRecordStore` on `createV1Client`, under the wolf token (same helper, same `X-Wolf` rule). When the SDK answers a typed `unavailable` error, the tool says consolidation is not available yet and names the owner feature from the error (or "a later feature" when it names none); other failures keep the old "Consolidation failed" text.
- **`kb_inbox`, `kb_contribution`, `kb_parked`, `kb_status`, `kb_sweep_status`** read and write the wolf's local knowledge-base files. They do not call the hub and stay as they are.
- **Usage:** no wolf tool reads usage. The hub's usage reads are open to a wolf token (see Scope), so the SDK and CLI can serve them; a tool would be additive.
