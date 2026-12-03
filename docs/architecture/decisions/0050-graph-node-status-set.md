# 0050. The pack graph uses one small closed status set

Status: accepted (work-wolfpack-MfQN0Ui, feature work-wolfpack-wj8jsEO, F11; owner sign-off 3 Dec 2026).

## Context

The live graph (11-graph.md) shows wolves, threads, machines and more with one status vocabulary. Today's words are spread over thread `active`/`idle`, thread `queued`/`running`, and wolf `online`/`offline`. `objects.ts` already exports a `GraphNodeStatus` for the plan-graph objects (`todo | doing | done | blocked | skipped`).

## Decision

1. The pack graph status is the closed set `active | idle | queued | offline | needs-you`: `PACK_GRAPH_NODE_STATUSES`, `PackGraphNodeStatusSchema`, type `PackGraphNodeStatus` (`packages/protocol/src/graph.ts`).
2. The names carry the `Pack` prefix because `GraphNodeStatus` and the `Graph*` schema names already belong to the plan-graph objects in `objects.ts` and `schemas.ts`. Renaming those is out of scope.
3. Mapping from today's words (done where the graph is built, not in the contract): `thread-active` and `running` to `active`, `thread-idle` to `idle`, `queued` to `queued`, wolf or machine offline to `offline`, an open needs-you card to `needs-you`.

## Consequences

Easy to render; it loses nuance (a thread's step travels in its own field). A new status is a contract change.
