# 0044: Wolf tokens read usage and KB activity pack-wide

Status: accepted (signed default (a) of F14 question 2, work-wolfpack-UJce6CS)

## Context

F14 question 2 asked how much a per-wolf token may do: (a) every verb except an owner-only list, or (b) an explicit wolf allow-list. The signed default is (a): a wolf can do what the CLI can, within its token's scope. The CLI exposes five pure reads that a wolf token could not reach before: `hubUsage`, `hubUsageStats`, `hubKbHistory`, `hubKbActivity` and `hubActivityStats`.

## Decision

- Under (a), a wolf token may call those five routes (`WOLF_VERBS` `allow`; `ROUTE_SCOPES` `DEVICE_WOLF` / `OWNER_WOLF`).
- The reads are pack-wide. A wolf sees every wolf's spend and activity, and KB history and KB activity across all domains. There is no per-domain grant filter on them, unlike `hubKbManifest` and `hubKbChanges`, which filter by the caller's domain grants.
- A machine token still cannot read them. The only protection is the route scope at dispatch (`ROUTE_SCOPES`), since the handlers no longer check the caller's kind. `hubd.scopes.test.ts` asserts a 403 for a machine token on each of the five routes.

## Why

The CLI already serves these reads to the owner's tokens, and a wolf acting as the CLI would otherwise need an exception per verb. The data is pack-internal (spend, activity, KB history) and the wolves of one pack are not adversaries; a per-domain filter would need a grant model for usage that does not exist yet.

## Consequences

A wolf can see what other wolves spent and did. Per-domain filtering of KB history and KB activity, and per-wolf scoping of usage, is a possible later tightening; it would narrow these handlers without changing the route scopes.
