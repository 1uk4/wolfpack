# 0011. Owner KB management: preview, one batch, audited, restorable

Status: accepted (task `work-wolfpack-O8OuSQ8`, feature F8). Follows 0010.

## Context

Doc 09 section 11: retire, move, delete and restore are owner-only, show a preview, and leave an audit line with actor, reason and a
restorable revision. Until now retire was a two-step (copy to `versions/`, then a delete commit) with the reason "kb commit".

## Decision

1. **Routes** (hubd, one module `kb-manage.ts`, owner device token only, else 403 before the body is read):
   `POST /v1/kb/entries/{retire,move,delete,restore}` and `GET /v1/kb/entries/:id/history` (history is owner-only too). Bodies carry a required non-empty `reason`
   and `confirm?`. The preview gives a `hash` per entry; a confirm must send `expect: {<id>: hash}`, and a file that changed since is 409 `changed_since_preview` (nothing written). The batch is then built from a fresh read with prevHash, so a write between that read and the queue turn is a stale-write 409 as well. `toSection` must match `sec-<domain>-<6id>` (schema), so no newline or colon reaches frontmatter. Without `confirm` the answer is `{status: "preview", files, sections, entries[].restoreFrom}` and nothing is written.
   With `confirm: true` the route builds ONE writer-queue batch (so it is journal-atomic and prevHash-checked): a `versions/<id>/<ts>-<kind>.md`
   snapshot of the prior text, the file moves, `RETIRED.md`, and one `append` of `entry_managed` lines to `_den` `ledger/events.jsonl`.
   The queue's own post-step updates `_sections.json` membership and prunes emptied sections in the same turn.
2. **Ledger.** New event `entry_managed {action, entryId, domain, actor, reason, revision?, to?}`; `actor` is `<kind>:<id>` from the token.
   `entry_retired` also gains an optional `actor`. Curator events are unchanged and stay valid. The revision log (`changes.jsonl`) is not
   changed: the ledger line is the audit, and its `revision` names the restoring file.
3. **Retire** refuses an anchored entry (409, `details.kind: "anchored"`) unless `force`. **Delete** is the purge: only a retired entry
   (`not_retired` otherwise); a `versions/<id>/<ts>-purged.md` snapshot is kept, so it is restorable.
4. **Restore** takes `from: "retired"` or a `versions/<id>/<name>` name. A specific versions file comes back byte for byte. `retired` or a
   `-purged` snapshot (both hold the retired text) use the latest `-retired` versions snapshot, the exact live bytes taken at retire, when one
   exists; otherwise the retired text with the retire keys dropped (`liveText`). A live entry never says `status: retired`. It refuses with 409
   `details.kind` `id_clash` or `anchor_clash`, and writes its own `entry_managed` line.
5. **Move.** Within a workspace it rewrites `section:`; moving to the current section is 409 `no_change`. Across workspaces the writer queue requires
   `id == kb-<domain>-<suffix>`, so the id CANNOT be kept: the suffix stays and the prefix changes. The target must have no entry with the new
   id (`id_clash`) and no entry with the same anchor (`anchor_clash`). `entry_managed` is written on BOTH ids (old: `to=<newId>`; new: `from=<oldId>`)
   and `history(id)` follows that mapping both ways. Links are not rewritten: the preview lists the entries whose `[[old id]]` links will break (`brokenLinks`).
6. **CLI.** `hubd kb-retire` against a running hub now calls the retire route (one batch, reason "kb-retire" unless given). The
   `wolfpack-kb` `retire` verb, which refused on a hub-owned store, now goes through the hub (preview, then confirm with the hashes) with `packages/kb-curate/src/hub-client.ts`.
   Credentials: `KB_HUB_URL` plus `KB_OWNER_TOKEN`; or, with neither set, the `hubUrl` and `token` of workerd's `hub.json`. The hub.json token is only
   used with the hub.json URL: with `KB_HUB_URL` set, `KB_OWNER_TOKEN` is required. A paired worker token is not an owner: the hub answers 403.
   Calls time out after 30 s. `reindex` stays refused on a hub-owned store (the hub re-renders the projections itself).
7. **Migration** (note 2026-12: `hubd kb-migrate-retired` was removed in #200, work-wolfpack-B5jB0kf; historical). `hubd kb-migrate-retired --data-dir <dir> [--dry-run]` calls `migrateRetiredFromVersions` per declared domain. A real
   run needs the hub stopped (it takes the writer lock); the dry run reads only.

## Deferred

`kb section ...` management and `section:` moves of whole sections are not part of this task. The CLI verbs `move`, `delete`, `restore` are
not added (F3 owns CLI verbs); the SDK has `kb.retire`, `kb.move`, `kb.delete`, `kb.restore`, `kb.history`.
