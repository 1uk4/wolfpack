# 0106: The hub answers every error in the v1 envelope, ahead of F18

Status: accepted (work-wolfpack-BBMX0Bg, F17f lane A1)

## Context

The v1 contract says every error is `{ error: { code, message, details?, requestId } }`. Until now the hub answered the flat legacy body `{ code, message, retryable, details? }` and the envelope was due at the F18 cutover. Strict conformance cannot pass while two shapes are on the wire, and the console and SDK would have had to speak both.

## Decision

- **The envelope moves from F18 to F17f.** `send()` and `sendWork()` in hubd, and the relay's error answers (`sendV1Error`), convert every status of 400 and up through one function, `toV1ErrorBody` in `packages/protocol/src/v1/errors.ts`. Each answer gets a fresh `requestId`.
- **One mapping table**, `LEGACY_TO_V1_CODE` in the same file:
  - `unauthorized` becomes `unauthenticated` (still 401).
  - `request_forbidden` becomes `forbidden`; `memory_busy` and `thread_running` become `busy`; `request_pending` becomes `conflict`. The original code goes in `details.reason`.
  - An unknown code is chosen by status. `engine_error` with 503 becomes `machine_offline`.
- **Codes added to the v1 enum** (they have no v1 equivalent): `engine_error` 502, `memory_unavailable` 409, `promote_unavailable` 409, `kb_unavailable` 409, `thread_open` 409, `thread_graduated` 409, `too_large` 413, `cost_cap_exceeded` 422, `request_timeout` 408.
- **The status follows the v1 table**, so a few statuses changed: `not_ready` is 422 (was 409), `busy` is 409 (a full upload queue was 503).
- **`retryable` is gone from the wire.** Clients derive it from the restored (legacy) code, so `memory_busy` and `thread_running` stay not retryable. The retryable set (`V1_RETRYABLE`): `busy`, `engine_error`, `machine_offline`, `machine_timeout`, `request_timeout`, `rate_limited`.
- **An unknown code keeps the incoming status** and takes the generic code for it (`GENERIC_CODE_BY_STATUS`; a 4xx not in the table is `invalid_request`, anything else `engine_error`). A v1 code the SDK's legacy table does not know keeps its v1 code on `ProtocolError`.
- **A refused machine command** (409 `not_sent_*`, 504 `timeout`) is an envelope too: the status is kept (the code is the generic one for it, `conflict` or `machine_timeout`) and the command result is under `error.details`. `commandResultOf` unwraps it; a 200 result is the plain body.
- **`GET /v1/threads` and `GET /v1/tokens` return `{ items, next }`.** The wolves a thread list could not ask are named in the `X-Wolfpack-Unavailable` response header: percent-encoded JSON, at most 50 entries, each message cut to 120 characters. The SDK decodes it into an `unavailable` field on the page result.
- **The SDK parses the v1 envelope.** `packages/client/src/http.ts` (since removed; the parsing is in `packages/client/src/transport/request.ts`) kept one fallback for the flat body, marked "delete at F18"; there is no other alias.

## Exceptions

Two answers are not envelopes: a WebSocket upgrade refusal (a bare HTTP status, there is no body to carry one) and the error frame inside an SSE stream (the stream is already 200; the frame keeps its own shape).

## Mapping

- Lossy (original in `details.reason`): `request_forbidden` to `forbidden`; `memory_busy` and `thread_running` to `busy`; `request_pending` to `conflict`; `unauthorized` is renamed `unauthenticated`.
- Status moves: `not_ready` 409 to 422; a full upload queue and the device-mint rate limit `busy` 503 to 409; the failed-pairing limit is now `rate_limited` 429 (it was a `busy` body).
- A relayed `engine_error` 503 becomes `machine_offline` 503.

## NOT_YET_STRICT

`hubd-contract.test.ts` runs strict conformance over every route except a list of 26, each with its reason (no-route, offline-host, loose-body, precondition-order, undeclared-code, no-fixture). The list is removed by work-wolfpack-SjKS2J2 (A2).

## Consequences

- Strict conformance no longer fails on the envelope or on the placeholder ids. What is left is listed in the task report: unserved routes (lane A2) and probe-order or undeclared-code mismatches on routes whose host is offline in the test hub.
- Anything that read `body.code` off a hub answer reads `body.error.code`.
- The hub test runs strict on all but the routes in NOT_YET_STRICT.

**Now:** `toV1ErrorBody` and `LEGACY_TO_V1_CODE` are gone from `@wolfpack/protocol`. Daemons build the envelope with `v1ErrorEnvelope(code, message, requestId, details?)` (v1 codes only) or `v1ErrorEnvelopeOf` (a daemon `HttpError` code mapped to its v1 code). hubd keeps a private table in `work-idempotency.ts` to rewrite on-disk records written before v1. The client reads only the v1 envelope: any other body is a generic `server_error` with the status.
