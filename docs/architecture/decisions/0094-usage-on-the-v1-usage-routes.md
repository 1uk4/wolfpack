# 0094: Usage reads the v1 usage routes, and Activity stays independent of Graph

Status: accepted (work-wolfpack-iBwerar, F17b task 14)

## Context

The old console's Usage page read its own `/api` routes and carried chat and job accounting that the hub no longer owns. Activity was drawn as part of the graph page.

## Decision

- **Usage reads through the SDK only:**
  - `GET /v1/usage` (paged) for the rows;
  - `GET /v1/usage/stats?by=` for the totals and the day chart.
- **Usage has no console server, no `/api` route, and no chat or job code.**
- **Activity is its own system,** not a part of Graph. It is built in F17d, which owns Graph and Activity. F17b brings in only F17d's graph base (decision 0093).

## Consequences

- Usage shows what the hub records, and nothing the console infers.
- Graph and Activity can ship and change separately.
