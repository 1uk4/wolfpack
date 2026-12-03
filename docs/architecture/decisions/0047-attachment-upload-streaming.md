# 0047: Attachment uploads stream through the relay

Status: accepted (work-wolfpack-RXFEwGT F15, work-wolfpack-X5DuFXL)

## Context

The relay tunnelled request bodies whole, capped at `LINK_RELAY_MAX_BODY` (2 MiB). Thread attachments go up to `ATTACHMENT_MAX_BYTES` (5 MiB), so images through the hub would fail or need the whole body in hub memory.

## Decision

- The hub streams an upload: `req` without a body, then request-body `chunk` frames of at most 256 KiB, with the same pause/resume flow control as responses, in both directions. workerd's relay pipes them to wolfd.
- A machine announces support with `relayBody` in `hello`. This changes F12's workerd relay request path only; the outbox and the command channel are untouched.
- Flow control is flush-driven: each chunk frame carries a flush callback (`ws.send(data, cb)` through `sendToHost`), and the callback resumes the client's body once the socket backlog is below 256 KiB. One shared back-off timer (5 to 100 ms) is the fallback; there is no per-upload polling.
- Timers: a client silent for `uploadIdleMs` gets `408 request_timeout` (a new additive code); the machine's head timer (`504`) runs only when the body is complete or held on the socket backlog, and never while the machine's `pause` is outstanding. `maxUploads` (default 8) bounds the uploads held at once.
- Limit: setting `attachmentMaxBytes`, default `ATTACHMENT_MAX_BYTES`. The hub refuses from a declared `Content-Length` with `413 too_large` before any `req`; a chunked upload is cut at the limit with 413 and `cancel`, so the machine has seen those bytes.
- Old machine (no `relayBody`): the body is buffered whole up to 2 MiB; larger gets 503 and no `req`.

## Consequence

Hub memory per upload is bounded by the flow control, not the file size. Old machines keep working for small uploads.
