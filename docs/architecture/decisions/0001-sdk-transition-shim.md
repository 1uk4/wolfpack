# 0001. The SDK is typed from V1_ROUTES; a transition shim bridges today's hub

Status: superseded (F18, work-wolfpack-dbGLqeS): `v1/transition.ts` and the legacy `ROUTES` table are deleted and the SDK sends every route direct; see [sdk.md](../sdk.md). Was: accepted (owner decision, work-wolfpack-GM2Rwa4, feature F2).

## Context

`@wolfpack/protocol` has the strict `/v1` route table (`V1_ROUTES`, F1b). Nothing serves it yet: hubd and workerd dispatch the
legacy `ROUTES` table, whose paths, list shapes and error bodies often differ (`/v1/wolves/:name/settings` vs `/v1/wolves/:name`,
`{wolves: [...]}` vs `{items, next}`, `{code, message, retryable}` vs the v1 envelope). The SDK must be written against the final
contract, and still work against today's servers.

## Decision

1. SDK methods (`createV1Client`, `packages/client/src/routes/`) are typed from `V1_ROUTES`. One route, one method, registered in
   `ops.ts`; request and response are validated with the route's schemas.
2. One module, `v1/transition.ts`, is the only place that knows about the legacy servers. It does four things:
   - (a) a legacy list answer (bare array, `{items}` without `next`, or a named list such as `{wolves}`) becomes `{items, next: null}`;
   - (b) a legacy error body becomes the typed v1 error (codes renamed through `V1_COMPAT`, others mapped by status);
   - (c) where a legacy route is an equivalent of a v1 route at another path, query, body or answer shape, the `LEGACY` table routes the call there (`threads.update` takes several legacy calls). Every core route must have an entry (a test enforces it, both ways);
   - (d) a v1 route with no equivalent today (including every `shape: "minimal"` route nobody serves) is still a typed method but
     throws a typed `unavailable` error naming the owner feature, without sending anything. Owners: machines create/delete/commands
     F12 (F5-10: pack, machine get/update, wolf create and presence are served by hubd, so they are direct); work patchBatch/get/appendRecord/hold/unhold/graduation F7; threads
     get-focus/set-focus/clear-focus F13 and list without `wolf` F13 (cross-wolf relay F15); attachments F15. Nothing is owned by F18.
   - Client-side failures (a request that fails the route schema, or a shape today's hub cannot take) are `invalid_local`, status unset.
3. Everything else in the SDK is final and has no knowledge of the shim.

## Consequences

- Delete `v1/transition.ts` at F18, when hub and wolfd serve `V1_ROUTES`: `resolve` becomes the identity, `fixList` and
  `normaliseError` go away, and every `unavailable` method starts working with no SDK change.
- The legacy `HttpConsoleClient` stays until F2-8 repoints its callers. Now: gone; the client is `@wolfpack/client` (`createV1Client`).
- Minimal-shape routes have no exported protocol types, so their method types are local placeholders (marked `F1c placeholder`
  in `ops.ts`); runtime validation still uses the route's schema.

## Known losses and gaps while the shim lives

- `machines.list` is the distinct machine names in the pack inventory (no machine registry yet); `machines.keys` answers one
  `pubkey` entry per machine from `GET /v1/machines/keys`.
- `threads.answerCard` / `skipCard` answer `{ok: true}`: today's `started | steered | queued` ack is dropped.
- `threads.update` is not atomic (settings, close/reopen, read-back are separate calls). `threads.get` reads the legacy detail with
  `limit=1` and keeps the summary.
- `work.list` needs `workspace` (legacy `domain`); `stage`, `assignee`, `partOf` filter the answer client-side and `limit`/`cursor`
  are ignored (one page). `work.create` takes one item (no array form); the legacy `{id, item}` answer becomes `{item}`.
- Work graduation stays unavailable (F7). Legacy routes with no v1 route yet are not in the SDK.
- Rest of the routes (F2-5). Direct: `kb.getEntry`, `settings.get`, `prefs.get/put`, `memory.consolidate/promote`. Mapped: `presence.get`
  (`/v1/activity/presence`), `kb.graph`, `kb.activity` (only `domain` and `limit` go through, `cursor` is dropped), `kb.listDomains` and
  `kb.getDomain` (from `/v1/registry/domains`), `kb.rebuild` (`/v1/admin/kb/rebuild/preview`), `memory.status` (`/memory`), `memory.topics`
  (`/memory/session-topics`), `memory.observations` (only `limit`). `kb.match` is LOSSY: one text becomes one `{title, body}` candidate and
  only each match's `id` and `score` survive. Unavailable: `settings.update` -> F12 (F5 built no settings route; settings are pack.yaml via `pack.patch`);
  `kb.listCommits` -> F8; `contributions.*` -> F9; `usage.*` -> F10; `updates.get` -> F12. `pack.*` and `presence.setConsole` are direct since F5-10.
- `memory.topics` and `memory.observations` are not pages: protocol's route schemas are `{topics,...}` and `{observations,total,...}`, so the
  SDK returns them as is (F9a should page them). There is no `doctor` route in V1_ROUTES, so there is no doctor method.
- `events.stream` filters `types` / `workspace` client-side until F4 (the hub ignores both). Frames are today's legacy `HubEvent`s
  (`work.changed`, `kb.changed`, `resync`, ...), not the v1 envelope: legacy `domain` stands in for `workspace`, and a type group such as
  `work.*` matches `work.changed`. `resync` is always yielded. Streams reconnect with `Last-Event-ID` (also `threads.stream`).
- Error responses carry `retry-after` in `V1ClientError.headers` (F2-6).
- `wolfpack logs -f` on remote hosts (`packages/cli/src/commands/sdk-groups.ts`; the old `backend/remote.ts` is since removed) now polls once a second over a 200-line window instead of
  streaming SSE: up to 1 s latency, and lines are dropped when more than the window arrive between two polls. Until F12 (logs on the channel).
- A fan-out (one v1 call made of several legacy calls, e.g. `threads.update`) sends `If-Match` on its first write only, never on its
  read-back GET; `Idempotency-Key` goes on the legacy POSTs actually sent.

## status and logs (F2-7)

- `createMachineOps` (packages/client/src/machine-ops.ts) is outside the /v1 route table: neither `status` nor `logs` has a v1 route. It is
  transition code and goes away at F12 with the rest of the shim (logs move to the channel).
- The SDK picks the transport, never the caller: a machine listed in `agents` uses its direct agent (`GET /logs/:target?lines=N`,
  `GET /wolves`, `X-API-Key`); every other machine goes through the hub (`logs.fetch` via the legacy `POST /v1/machines/:id/commands`,
  which answers synchronously with a CommandResponse, and `GET /v1/wolves`). Both return the same values and the same V1ClientError codes
  (unknown log -> `not_found`, `not_sent_offline` -> `machine_offline`, timeout -> `machine_timeout`, unsupported -> `unavailable`).
- `follow` is polling, on both transports: the only primitive is a tail of N lines. Each poll yields the lines after the longest overlap
  with the previous tail. Limits: no timestamp cursor (bare lines), a burst larger than the window (200..1000) loses its oldest lines,
  and verbatim repeated lines across a poll boundary can be dropped. The agent's SSE `follow=true` is not used so both paths behave alike.
- The agent path is the single X-API-Key exception until F18 (F2-3: the SDK otherwise never sends it): the legacy packages/agent accepts only that header. It is built in ONE function, `legacyAgentHeaders` in v1/transition.ts, and a test scans the SDK sources so no other file can name it.
- `machines.commands` in the v1 table stays unavailable (F12); the legacy route is used directly here, not through the shim.

## Callers left on /v1/workapi or direct HTTP until F18 (F2-9)

Moved onto the SDK: the wolfd approvals stream (`events.stream`; the old `hub-approvals.ts` is since removed, now `packages/client/src/glue/hub-events.ts`) and the CLI's remote wolf logs (`cli/src/commands/sdk-groups.ts` -> `createMachineOps().logs`, agent transport).

Left, with the reason. "workapi" callers send the wolf token as `X-API-Key` to `<hub>/v1/workapi/work...`. The v1 route is either unavailable today or loses what the caller needs (`fields=summary`, `ids`, `archived`, `partOf` without a workspace, one-page lists, actor headers).

| Caller | Endpoint | v1 method that replaces it | Why left, owner |
|---|---|---|---|
| harness/wolfd/memory-read.ts:233 | GET /work/:id | `work.get` | unavailable, F7 |
| harness/wolfd/memory-read.ts:254, 312, 390 | GET /work?domain&fields=summary[&archived=0][&ids=] | `work.list` | the SDK drops `fields`, `archived`, `ids` and paging. F7 |
| harness/wolfd/memory-read.ts:288 | GET /work?partOf= | `work.list` | needs `workspace`. F7 |
| harness/wolfd/threads/task-notice.ts:50 | GET /work?domain&partOf&fields=summary | `work.list` | `fields=summary` dropped (heavy log/criteria payload); a wolf token on /v1/work is unverified. F7 |
| harness/wolfd/server.ts:805 (noteOnFeature) | PATCH /work/:id {note} | `work.update` | F14 (per-wolf token; F5-6 issues it): the SDK sends Bearer to the hub origin and has no X-Wolf, so it moves with the wolf tools under the wolf's own token |
| memory/src/work-record.ts:455, 463 | WorkClient (all task_* tools) | `work.*`, `work.appendRecord` | actor headers: F14 (per-wolf token; F5-6 issues it), the task_* tools become SDK wrappers. appendRecord is unavailable: F7 |
| harness/telegram/index.ts:636 | POST <endpoint>/transcribe | none | no v1 route for transcription; needs an owner (F15 attachments is the closest) |
| memory/src/crawl/hub.ts:119, 273, 293, 315 | /v1/contributions, receipts, check, registry/domains | `contributions.*`, `kb.listDomains` | `contributions.*` unavailable. F9 |

Done by F3 (rows removed, files deleted or moved): `cli/src/commands/pr.ts` (moved to `packages/devtools`, reads work through its own client), `commands/work-doctor.ts` (now `workspace doctor` on the hub doctor route), `commands/work-backfill.ts` (deleted), `hub-registry.ts` (deleted; workspaces go through the SDK), `agent-client.ts` (deleted; wolf and machine verbs use the SDK and the machine channel). No CLI file is left on this list.

F6-4 and F6-13 (work-wolfpack-pO2VBXV) done: the workspace routes are served and direct (decision 0026), `workspaces.create` and `delete` replace the CLI's registry-domain calls, and no workspace caller bypasses the SDK; the only `/v1/registry/domains` caller left is `memory/src/crawl/hub.ts` (F9).

F5-10 (work-wolfpack-2cTqz0P) done: pack get/put/patch and `GET /v1/wolves` are direct (hubd answers v1 `items` as pack-backed rows with the legacy roster fields, plus the legacy `wolves` array until F17); machines create/delete/commands and settings.update (in 06-contract, no F5 route) go to F12; the three callers above are re-owned to F14 and F11 with the reasons in the table.
Retired by F11 (`work-wolfpack-qzIQfSc`): `harness/wolfd/activity/activity-publisher.ts` no longer calls `POST /v1/activity` with a raw fetch; it uses the SDK `postActivity` (`packages/client`), which answers `{status, ok}` for 2xx, 401, 403 and 404 so the publisher keeps its back-off rules.
