# Current API (snapshot)

Snapshot at HEAD `f841eb0f` (2026-11-30). It will go stale. It is the starting point for the restructure, not a spec.

**Contract:** `packages/protocol/src/routes.ts` has 123 routes. hubd, workerd and wolfd dispatch through it.
- Auth: a bearer token on every `/v1` route unless noted.
- Validation: Zod from the protocol schemas, except the raw-bytes routes and the HTML pair page.

## hubd: 67 hub-scoped routes, plus 5 workapi routes, /healthz and the /v1/link WebSocket

| Route(s) | Purpose | System | Auth |
|---|---|---|---|
| GET /pair, POST /v1/pair | pairing page and code redemption | identity | none |
| GET /v1/tokens, POST /v1/tokens/pairing-codes, DELETE /v1/tokens/:id | devices and pairing codes | identity | hub |
| GET/PUT /v1/prefs/:key, GET /v1/settings | shared prefs and hub settings | identity | hub |
| GET /v1/wolves | wolf list | identity | hub |
| /v1/registry/{hosts,wolves,domains,subscriptions}[/:name], POST wolves/:name/retire (20) | registry CRUD | identity/machines | hub |
| GET/POST /v1/work, GET /v1/work/:id/record, PATCH/DELETE /v1/work/:id | work CRUD | work | hub |
| POST /v1/work/:id/{claim,unclaim,graduate,graduate-direct,requests} | work verbs and approvals | work | hub (claim/unclaim also worker) |
| GET /v1/work/requests[/:rid], POST …/:rid/{approve,reject} | approval queue | work | hub |
| /v1/workapi/work… (5) | Work API for VPS wolves (work-proxy.ts) | work | X-API-Key |
| POST /v1/contributions, GET …/receipts, POST …/check | memory contributions | memory | hub/worker |
| POST /v1/kb/{match,commits,sections/remove}, GET /v1/kb/{activity,graph,entries/:id} | KB write, read and match | knowledge | hub |
| GET /v1/kb/domains/:d/{changes,manifest}, POST …/manifest-diff | KB sync | knowledge | hub/worker |
| /v1/admin/kb/rebuild/{preview,apply,restore,plans} | KB rebuild | knowledge | admin |
| GET /v1/inventory, POST /v1/inventory/report | machine inventory | machines | hub/worker |
| POST /v1/machines/:id/commands, GET /v1/machines/keys, POST /v1/machines/:id/key/ack | machine commands and keys | machines/providers | hub/worker |
| GET /v1/events | hub SSE bus | channels | hub |
| POST /v1/activity, GET /v1/activity/{presence,stats} | activity and presence | usage/channels | hub |
| GET /healthz | health | other | none |
| WS /v1/link | worker host link | machines | worker |
| any of the 56 wolf-host routes | relay to the owning host | runtime | hub |

## workerd
GET /healthz and GET /v1/wolves (aggregate), plus forwarding of every other /v1/* route to wolfd by wolf name. No auth check; version header only.

## wolfd: 56 wolf-host routes, all local with no auth (hub auth when relayed)

| Group | Routes | System |
|---|---|---|
| Threads (18) | wolves/:name/threads GET/POST; threads/:id GET/DELETE; children; ledger; workspace/status; submit; abort; compact; close; reopen; bind; context; settings GET/PUT; wolves/:name/cards | runtime |
| Cards (7) | cards/:callId/{answer,skip,submit,note}, pages/:page/draft, questions/:qid/text; GET diagrams/:id | runtime/files |
| Attachments (2) | upload, fetch | files |
| Prompts and settings (8) | wolves/:name/prompts[/:id] GET/PUT/DELETE; wolves/:name/settings GET/PUT; settings/reveal; settings/restart | providers/runtime |
| Streams (3) | threads/:id/stream; wolves/:name/{events,activity} | channels |
| Memory (10) | consolidate, promote, status, topics/:id, observations, tree, tree/:workId, session-topics, topics/:id/keep-local, frame-file | memory |
| Work (6) | wolves/:name/work, record, graduate/{preview,confirm,status,observations} | work |
| KB (2) | wolves/:name/kb/{graph,entries/:id} | knowledge |

## Console: 91 route.ts files under /api, unversioned
- **About 52 one-to-one wolfd proxies:** threads, cards, memory, prompts, settings, graduation and so on.
- **hubd proxies:**
  - work/[id], graduate-direct, work/requests
  - devices, pair
  - machines/:id/commands, pack/machines/keys
  - pack/domains
  - kb/{graph,entries,pending}
  - hub/prompts, hub-url
  - activity/{presence,stream}
  - health/inventory
- **Console-local or reads the machine:**
  - health/* (restart, rollback, update, subscription, stream)
  - updates, release-notes
  - keys, stt/token
  - settings/*
  - graph/{positions,groups,render-settings}
  - needs-you, events, attachment-limit, pack/model-options
- **Auth:**
  - `proxy.ts` mirrors the cookie into a bearer, for GET navigations only.
  - WOLFPACK_SINGLE_MAC=1 injects a local bearer.
  - Validation is mixed, mostly hand-checked.

## Client SDK
`packages/client/src/http.ts` (831 lines). HttpConsoleClient builds its paths from ROUTES and parses responses with the route's response schema. It wraps about 62 routes. The console picks relay mode (hub token), a direct wolf (WOLFPACK_API_URL), or the mock.

## Proxy chains
- **Distributed:** browser → console → hubd → /v1/link WebSocket → workerd → wolfd.
- **Local:** console → workerd/wolfd over a socket or loopback.
- **Owners:**
  - hubd: work, registry, KB commits and sync, pairing, tokens, prefs, inventory, machine commands, activity.
  - wolfd: threads, cards, memory, prompts, wolf settings, attachments, streams, local KB reads.
  - console: health, updates, keys, graph layout, settings.

## Consolidation candidates
- **Same resource in two or three shapes:**
  - Work: hub /v1/work, wolf /wolves/:name/work, and /v1/workapi (a third shape, X-API-Key and {error} bodies).
  - Graduation: hub graduate and graduate-direct versus wolf graduate/*.
  - KB graph and entries: hub versus wolf.
  - Wolf settings versus hub settings and prefs.
  - GET /v1/wolves answered in three places.
- **RPC verbs:** claim, unclaim, retire, restart, reveal, compact, close, reopen, abort, bind, skip, answer, submit, approve, reject, graduate-direct, machine commands, manifest-diff, kb/match, contributions/check.
- **Versioning:** /pair, /healthz and the console /api have no /v1, and /v1/workapi is a separate shape. The console uses :slug where the contract uses :id.

## Breaks when the hub is remote
- /v1/link socket upstreams.
- workspace/status, workspace/graph and branch-graph (git via execFile).
- frame-file, attachments and diagrams (bytes on the wolf host).
- Console health/updates/release-notes/pack-health: read ~/.wolfpack and shell out to launchctl (mac-updater.ts, pack-actions.ts).
- Console keys and subscription-api (local files), session-witness.

Remote-safe: registry, work, workapi, kb, contributions, pair, tokens, prefs, events, activity.

## Counts
- **Contract:** 123 routes, 56 wolf-host and 67 hub-scoped.
- **Hub by system:** registry 20, work 14, knowledge 13, identity 8, machines 5, channels/usage 4, memory 3.
- **Wolf by system:** runtime 25, memory 10, settings/prompts/keys 8, work 6, channels 3, files 2, knowledge 2.
- **Console:** 91 route files.
- **work-server:** a dead 2-line stub.
