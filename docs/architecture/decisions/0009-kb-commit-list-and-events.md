# 0009. The KB commit list and the typed kb events

Status: accepted (work-wolfpack-oaAwox1, feature F8).

## Context

Decision 0001 left `kb.listCommits` (`GET /v1/kb/commits`) unavailable, owner F8: the hub only accepted `POST /v1/kb/commits`. It is the only row
0001 assigns to F8. No console, CLI or wolf code calls it, so no caller moved. The kb events had no typed v1 data for owner management.

## Decision

- **A commit is one recorded batch of one workspace.** Each row of `kb-rev/<domain>/changes.jsonl` gets an optional `c`: the first revision
  its batch took. Rows share a commit when they share `c`; an older row without `c` is its own commit. Nothing else about the log changed
  (no epoch change, retention still prunes a prefix).
- `GET /v1/kb/commits?limit&cursor&domain`: `{items, next}`, newest first by (time, domain, first revision). The cursor is the last item's
  position (`<ms>.<first revision>.<domain>`), so paging survives new commits. Only readable domains are listed (a worker: its host's
  subscribed ones; asking for another domain is 403). A bad limit or cursor is 400.
- Item: `{commit: "<domain>:<first rev>", domain, at, message, revisions: {from, to}, files: [{path, op}], action?, actor?, reason?}`.
  `action`, `actor`, `reason` come from the `entry_managed` ledger lines whose `revision` file the batch created. `message` is
  `<action> <ids>: <reason>` for a managed batch and `<n> files changed` otherwise. The old placeholder `{commit, at, message}` is a subset.
- The SDK method stays `kb.listCommits`; the shim maps it straight to the hub route (query forwarded). It was removed from the unavailable table.
- New v1 event data `kb.entry-managed {domain, entryId, action, actor, revision?}` (same facts as the ledger line, no reason). `kb.committed`
  and `kb.curated` keep their data. No event was renamed. The hub does not emit `kb.entry-managed` yet: the bus still carries the legacy
  `kb.changed` and `sweep_*` events, which map to `kb.committed` / `kb.curated` as before. Emitting the typed event waits for F4.

## Consequences

- The commit list reads the whole ledger once per page (not per commit) and only when the page is not empty.
- A scan-detected batch (librarian direct write) is a commit too, without actor or reason.
- Rows pruned by retention drop their commits; the list is not an audit log (the ledger is).
