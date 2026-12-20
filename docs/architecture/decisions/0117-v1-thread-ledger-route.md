# 0117: A /v1 route for a subagent thread's ledger

Status: accepted (work-wolfpack-AnktVA6).

## Context

The owner's subagent modal (class (c) code, ported into the new console) has a Ledger pane: every hand-off between a child, its parent and the owner, with a sender label on each. The wolf host already serves the ledger at `GET /v1/threads/:id/ledger` (legacy route `getLedger`, relayed by hubd), but the route was missing from the `/v1` route table, so the SDK client had no op and the console could not read it.

## Decision

- Add `GET /v1/threads/:id/ledger` to the `/v1` table, answering `LedgerResponseSchema` (`{ entries }`, oldest first).
- `LedgerResponseSchema` moves next to `LedgerEntrySchema` in `schemas.ts`; the legacy route table imports it.
- The client gets `threads.ledger`; its transition entry is `"direct"`.

## What already served it (checked, no server change)

- wolfd: `packages/harness/src/wolfd/server.ts:1508` (`case "getLedger"`). An unknown thread is `not_found` (`checkThread`, line 2051). A thread that is not a subagent is also `not_found`: `ledgerOf` (`subagents.ts:328`) returns undefined unless the id is one of the manager's children, and line 1511 turns that into 404.
- hubd: the request matches the legacy route named `getLedger` (same method and path), and the default branch relays any `/v1/threads/*` read to the wolf's host (`packages/hubd/src/server.ts`, the `isThread` branch of the dispatch default case).
- Read scope: `packages/hubd/src/services/auth/scope-policy.ts:96` lists `getLedger: DEVICE_WOLF`, so any paired token may read it.
- Conformance: `hubd-contract.test.ts` has a fixture for the route (strict conformance covers every `V1_ROUTES` entry).

## Alternatives

- Skip the Ledger pane: the modal would lose a behaviour the owner has today, against a direct port.
- Drop the pane for a plain transcript: same loss, and the sender labels are what tell a steer from a brief.

## Consequences

- One more read route in the `/v1` contract; the route/op registry tests cover it.
- The console reads it through `ThreadApi.getLedger`, which turns a 404 into "no ledger" (null).
