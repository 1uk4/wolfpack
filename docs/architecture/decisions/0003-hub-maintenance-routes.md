# 0003. Hub maintenance verbs: names, routes and what stays local

Status: accepted (F3-1, `work-wolfpack-3MbaO2l`). Closes the open item "exact names of the hub maintenance verbs, and where `work doctor` checks live" in 07-cli.md. Number 0003 because 0001 is taken and 0002 is reserved by an open F4 PR.

## Context

07 section 4 folds the `hubd` binary into `wolfpack`. Reading `packages/hubd/src/cli.ts` shows the verbs do not share one shape:

- `work-orphans`, `work-import` and `kb-backfill` take the work or KB writer lock on the data dir and require **hubd stopped** (even the `work-orphans` dry run). They cannot be routes on a running hub.
- `kb-retire` works stopped (writer lock) or running (the hub's operator routes). `rebuild` talks to the running hub (`/v1/admin/kb/rebuild/*`), minting a short-lived token.
- `export` needs the hub stopped; `import` needs a missing or empty dir.
- `pair` and `tokens` read and write `<dataDir>/auth/tokens.json`; a running hub honours a revoke at once. `tokens owner` is host-CLI only by design.

Only `rebuild` and `kb-retire` (running mode) are API-shaped today.

## Decision

1. `hubd serve|dev` become `wolfpack hub service ...` (local, 07 section 4). `dev` becomes a `--snapshot` flag of `hub service start`.
2. `pair` and `tokens list|revoke` become `wolfpack device pair|ls|revoke`, over the existing owner device routes when the hub is reachable. `device pair --owner`, `device owner` and first-owner bootstrap stay local (data dir, host CLI only).
3. Only operations that run on a live hub become owner-only routes `POST /v1/hub/maintenance/<op>`: `kb-retire` and `rebuild`. The actor must be `operator`; others get 403 `forbidden`.
4. Operations that need the hub stopped are **local commands**, marked so in help and refused with a clear error when the hub's lock is held. They get no routes.
5. Writes need `--yes`. A verb that has a dry run today keeps `--dry-run`. Without `--yes` a write prints what it would do and exits 2.
6. `work doctor` becomes `wolfpack workspace doctor`, calling `GET /v1/workspaces/:id/doctor` so the checks run server-side (the hub owns the work store). It is read-only and returns findings as a list; findings are not an error (exit 0). Backfill is deleted (07 section 8). The route joins the table in F3-10.

## Table

| Old verb | New CLI verb | Route or local | Errors and exit |
|---|---|---|---|
| `hubd serve`, `dev` | `wolfpack hub service start` (`--snapshot`) | local | launch failure 1 |
| `hubd pair` | `wolfpack device pair` | local (data dir) | bad kind 2 |
| `hubd tokens list` | `wolfpack device ls` | existing owner device route | 4 auth |
| `hubd tokens revoke` | `wolfpack device revoke <id> --yes` | existing owner device route | 3 not_found, 4 auth |
| `hubd tokens owner` | `wolfpack device owner` | local, host only | 3 not_found |
| `hubd export` | `wolfpack hub export --out` | local, hub stopped | lock held: 6 not_ready |
| `hubd import` | `wolfpack hub import --in --yes` | local, dir missing or empty | dir not empty: 5 conflict |
| `hubd work-orphans` | `wolfpack hub work-orphans [--apply] --yes [--force]` | local, hub stopped | lock held 6; over the safety limit without `--force` 5 |
| `hubd work-import` | `wolfpack hub work-import --yes [--dry-run]` | local, hub stopped | lock held 6 |
| `hubd kb-backfill` | `wolfpack hub kb-backfill --yes [--dry-run] [--force]` | local, hub stopped | lock held 6 |
| `hubd kb-retire` | `wolfpack hub kb-retire --id ... --yes [--dry-run] [--force]` | `POST /v1/hub/maintenance/kb-retire`; local when the hub is stopped | unknown id 3, anchored without `--force` 5, not owner 4 |
| `hubd rebuild preview\|apply\|restore\|list` | `wolfpack hub rebuild preview\|apply\|restore\|ls` (apply and restore need `--yes`) | `POST /v1/hub/maintenance/rebuild`, sub-op in the body, wrapping today's `/v1/admin/kb/rebuild/*` | stale plan 5, unknown plan 3 |
| `work doctor` | `wolfpack workspace doctor <id>` | `GET /v1/workspaces/:id/doctor` | unknown workspace 3 |

Exit codes are the 07 section 2 table.

## Differences from the proposed direction

`work-orphans`, `work-import` and `kb-backfill` are local, not routes, because they need the hub stopped. The route set is `kb-retire` and `rebuild` only. The contract's open line ("export, import, rebuild status, health, ledger") is narrowed to what a live hub can serve; health and ledger are not decided here.

## Consequences

- F3-10 adds `POST /v1/hub/maintenance/kb-retire`, `POST /v1/hub/maintenance/rebuild` and `GET /v1/workspaces/:id/doctor` to the route table, owner-only.
- The `hubd` binary stays until F18; the local verbs call its implementations in-process.
