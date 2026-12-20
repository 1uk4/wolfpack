# Hub thread relay

Status: **built** (F15, `work-wolfpack-RXFEwGT`). This page describes what the hub and the machines do now. The console UI that uses it is F16/F17.

The hub reaches a machine's thread routes over the `/v1/link` WebSocket. For threads the relay is frame-aware: it resolves a thread id to its machine, keeps a ring of recent frames per live thread keyed by the `<boot>:<seq>` cursor, pings idle client streams, answers a cursor that fell outside the ring with the machine's snapshot, and streams attachment uploads through with a size limit.

Code: `packages/hubd/src/server/routes/relay.ts` (requests, routing, uploads), `packages/hubd/src/services/relay/thread-ring.ts` (the pure ring: no I/O, no timers; the shared upstream, fan-out, pings and stall handling live in `relay.ts`), `packages/hubd/src/services/registry/link.ts`, `packages/hubd/src/services/auth/scope-policy.ts`; `packages/workerd/src/router/relay.ts` (the machine side); `packages/protocol/src/link.ts` (frames and defaults).

## Routing and ids

- Thread ids are `<wolf>/home`, `<wolf>/feature-<workItemId>` and `<wolf>/sub-<id>`. `wolfForRoute` (`packages/protocol/src/routes.ts`) takes the text before the first `/`; hub and workerd decode the id the same way.
- The hub maps the wolf to the one machine that hosts it (the registry plus the link's hello). An id with no wolf prefix, or a wolf the hub does not know, is a 404 `not_found` and no machine sees a request. An id never reaches a machine that does not host its wolf.
- Routes: every `/v1/threads...` route in `packages/protocol/src/routes.ts`, plus the attachment routes. The request path is the route path; no filesystem paths cross the link.
- Offline or asleep machine: `503 engine_error` with `details.presence` (`asleep` or `offline`), at once, never a hang. A machine that gives no response head within `headTimeoutMs` gives `504 machine_timeout` and the hub sends `cancel`. `504` is also what a request gets when the link is heartbeat-dead before the head. A link that closes cleanly is `503 engine_error`; a drop after the head ends a thread stream with an SSE `error` frame (a plain request after its head is cut).

## Scopes

Thread reads (lists, one thread, ledger, settings, context, focus, attachment and diagram reads, the stream) are `DEVICE_WOLF`: console, browser and wolf tokens in the route table. Thread writes (create, submit, upload, card answers, patch, compact, remove, archive, focus, abort) are `DEVICE_UP`: console and browser tokens only. The dispatch then refuses every worker-kind token (machine- and wolf-scoped alike) with 403 on all relay routes, the cross-wolf list included, before any relay code runs; so no token can read another wolf's threads, and no per-token filtering of the list is needed. Only console and browser tokens reach the relay. See `ROUTE_SCOPES` in `scope-policy.ts` and the relay branch of the dispatch in `server.ts`.

## Cross-wolf list

`GET /v1/threads` without `wolf` fans out to every online machine and merges the lists. Wolves the hub could not ask are reported in an optional `unavailable: [{wolf, presence, error?}]` next to `threads`; the field is absent when nothing is missing. With `?wolf=` the request goes to that wolf's machine only.

## Frames, ring, cursor and resync

- The machine's thread stream is SSE with `id: <boot>:<seq>` and a typed `ThreadEvent` per frame (`snapshot` and `error` are their own kinds; `[DONE]` ends it). `parseThreadFrame` turns each block into a `LinkThreadFrame` `{cursor?, kind: event|snapshot|done|error, data}`. A block the hub cannot parse (no type, bad cursor) ends the stream and the machine gets `cancel`.
- The hub keeps the last `ringFrames` (200) frames per live thread, keyed by the machine's own cursor. Cursors are never renumbered, so a cursor from before a drop still means the same frame.
- A client that sends `Last-Event-ID` inside the ring gets exactly the frames after it, once and in order, then live. Outside the ring (or another boot, a malformed cursor, or no cursor) it is a resync, and there are two cases. If the ring starts with a snapshot, the hub replays that snapshot and the frames after it to the new subscriber. Otherwise the hub cancels the shared upstream and opens it again without a cursor, so wolfd sends a fresh snapshot, and every subscriber already attached gets that snapshot too (it is a new baseline, not a duplicate); a non-cursor attach to an upstream that has no snapshot reopens it the same way. The hub never invents a snapshot.
- One shared upstream per live thread, fanned out to every subscriber. Attach is synchronous: a subscriber is never between replay and live. When the last subscriber leaves, the upstream stays open `idleCloseMs` (30 s) so a reconnect finds its ring, then closes and the ring goes with it.
- Ping: an idle client stream gets an id-only frame (`id: <cursor>`, no data) every `pingMs` (25 s) carrying the latest cursor, so a quiet thread still resumes from a recent point.
- Stalled client: a subscriber with more than `stallBytes` queued that is not draining within `stallMs` is destroyed alone; the others and the upstream go on. It resumes by cursor.
- Link down: open thread streams end with an SSE `error` frame (not a hang); so does a malformed frame from the machine after the head (the hub also sends `cancel`), and an error body over 64 KiB before the head is a `502 engine_error`, never truncated JSON; the client reconnects by cursor when the machine is back.

## Attachments

- Uploads stream: the hub does not buffer the body. It sends `req` with no body, then request-body `chunk` frames (at most `LINK_RELAY_CHUNK_BYTES`, 256 KiB) with the same pause/resume flow control as downloads, in both directions. The hub holds the client's body while 1 MiB sits unflushed on the machine's socket or the machine has sent `pause`, and resumes below 256 KiB. Resumption is driven by the socket's flush: each chunk frame is sent with a flush callback (`sendToHost(host, frame, flushed)` in `link.ts`, passed to `ws.send`), and the callback re-runs the pump. One shared fallback timer (5 ms backing off to 100 ms) covers backlog that is not the upload's own, so there is no per-upload polling. workerd's `relay.body` pipes the chunks to wolfd.
- Timers: while the hub is reading, a client that sends nothing for `uploadIdleMs` gets `408 request_timeout` (retryable) and the machine gets `cancel`. The machine's head timer (`headTimeoutMs`, `504 machine_timeout`) runs only once the body is complete, or while the hub is held on the socket backlog, and never while the machine's `pause` is outstanding: a slow client or a paused machine is not a machine timeout.
- Cap: at most `maxUploads` streamed uploads at once per hub (more get `503 busy`); each holds at most about 1 MiB on the socket plus one chunk, and the per-host in-flight cap still applies.
- Capability: the machine says `relayBody` in its `hello`. The hub refuses an over-limit upload from its declared `Content-Length` with `413 too_large` before any `req`: the machine sees no bytes. A chunked upload has no declared length, so the machine does see the bytes up to the limit; the hub then cuts it with 413 and `cancel`.
- Old machine (no `relayBody`): the body is buffered whole, at most `LINK_RELAY_MAX_BODY` (2 MiB); larger is `503`, without a `req`.
- Downloads stream as before; the machine's refusal of another thread's attachment id is a 404.

## Settings

| Setting | Default | Meaning |
|---|---|---|
| `ringFrames` | 200 | Frames kept per live thread |
| `pingMs` | 25 000 | Ping on an idle client stream |
| `stallBytes` | 256 KiB (`LINK_RELAY_PAUSE_HIGH`) | More than this queued on a client counts it as stalled |
| `stallMs` | 30 000 | Not draining for this long while stalled: close it |
| `attachmentMaxBytes` | 5 MiB (`ATTACHMENT_MAX_BYTES`) | Upload limit |
| `idleCloseMs` | 30 000 | Upstream stays this long after its last subscriber |
| `headTimeoutMs` | 30 000 (`LINK_RELAY_HEAD_TIMEOUT_MS`) | No response head, or a complete upload the machine does not answer: 504 `machine_timeout` |
| `uploadIdleMs` | 30 000 | A client silent this long mid-upload: 408 `request_timeout` |
| `maxUploads` | 8 | Streamed uploads held at once; more get 503 `busy` |

The defaults are `THREAD_RELAY_DEFAULTS` in `packages/protocol/src/link.ts`. All settings are set through the `threadRelay` option of `createHubServer` (each key overrides its default); there is no config-file key yet.

## SDK watch

The v1 client watch (`threadId`, `opts`) works against a machine or the hub (same route, `hub.relay`). The hub's closing `error` frame (a link drop after the head) counts as a lost connection: the client reconnects from its cursor. The `<boot>:<seq>` id of the last frame is its only resume state: it is sent as `Last-Event-ID` on every reconnect, id-only pings advance it, a snapshot goes to `onSnapshot` and is otherwise just a frame, and the client keeps no numeric id and drops nothing. `opts.cursor` seeds the first request; `opts.from` (a bare seq) is deprecated and only seeds the first `Last-Event-ID`.

## Tests

- `packages/hubd/src/services/relay/hubd-threads-relay.test.ts`: routing and id resolution, ordered frames across split chunks, malformed frame, resume inside the ring, shared upstream, snapshot resync, ping, stalled client, link down, offline and timeout, scopes, cross-wolf list, uploads (limits, streaming, old machine, a stalled client gets 408, a long machine `pause` is not a 504, the `maxUploads` cap) and downloads; a malformed frame ends the stream with an error frame, an error body over 64 KiB is a 502, and a wolf-scoped token is refused on the list and per-wolf routes.
- `packages/hubd/src/services/relay/thread-ring.test.ts`: the ring (replay, resync, eviction, boot change, a seq that does not advance, snapshot restart).
- `packages/hubd/src/services/relay/relay.test.ts`, `relay.body.test.ts`, `proxy.test.ts`: the machine side over a real link, flow control, the SDK watch surviving a dropped connection through the hub, and request-body frames out of order, past the declared length, after wolfd already answered, or for an unknown id.
- `packages/client/src/glue/hub-events.ts` and the `packages/client/src/mock/conformance.*` suites cover the client side (cursor resume, pings, snapshot).
- `packages/protocol`: frame parsing and the `machine_timeout` 504 / `request_timeout` 408 wire mapping.

## Where this departs from the design docs

The design docs are frozen; each departure has a record in `docs/architecture/decisions/`:

- [0045](decisions/0045-hub-ring-supersedes-stateless-hub.md): the hub keeps a ring; 06-contract section 5 said it stores nothing.
- [0046](decisions/0046-only-thread-traffic-moves-to-link-frames.md): only thread traffic moves to link frames; the outbox lanes stay on HTTP.
- [0047](decisions/0047-attachment-upload-streaming.md): streamed uploads and the `relayBody` capability.
- [0048](decisions/0048-cross-wolf-list-unavailable-and-thread-scopes.md): the `unavailable` field, thread scopes, and offline staying a 503.

Design: [13. Console, section 5](../design/restructure/13-console.md#5-the-thread-move), [04. Thread, section 8](../design/restructure/04-thread.md#8-remote-client), [06. Contract, section 5](../design/restructure/06-contract.md#5-distributed-and-all-local). Related: [reliability.md](reliability.md), [thread.md](thread.md), [sdk.md](sdk.md).
