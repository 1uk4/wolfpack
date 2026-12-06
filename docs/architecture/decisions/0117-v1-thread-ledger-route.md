# 0117: A /v1 route for a subagent thread's ledger

Status: accepted (work-wolfpack-AnktVA6).

## Context

The owner's subagent modal (class (c) code, ported into the new console) has a Ledger pane: every hand-off between a child, its parent and the owner, with a sender label on each. The wolf host already serves the ledger at `GET /v1/threads/:id/ledger` (legacy route `getLedger`, relayed by hubd), but the route was missing from the `/v1` route table, so the SDK client had no op and the console could not read it.

## Decision

- Add `GET /v1/threads/:id/ledger` to the `/v1` table, answering `LedgerResponseSchema` (`{ entries }`, oldest first). 404 for a thread that is not a subagent.
- `LedgerResponseSchema` moves next to `LedgerEntrySchema` in `schemas.ts`; the legacy route table imports it.
- The client gets `threads.ledger`. Its transition entry is `"direct"`: the path, method and shape are the ones wolfd and hubd already serve, so no server code changes.

## Alternatives

- Skip the Ledger pane: the modal would lose a behaviour the owner has today, against a direct port.
- Drop the pane for a plain transcript: same loss, and the sender labels are what tell a steer from a brief.

## Consequences

- One more read route in the `/v1` contract; the route/op registry tests cover it.
- The Ledger pane and its sender labels live in the thread system and read it through `ThreadApi.getLedger`.
