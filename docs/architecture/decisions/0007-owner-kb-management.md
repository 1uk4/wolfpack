# 0007. Owner KB management: preview, one batch, audited, restorable

Status: accepted (task `work-wolfpack-O8OuSQ8`, feature F8). Follows 0006.

## Context

Doc 09 section 11: retire, move, delete and restore are owner-only, show a preview, and leave an audit line with actor, reason and a
restorable revision. Until now retire was a two-step (copy to `versions/`, then a delete commit) with the reason "kb commit".

## Decision

1. **Routes** (hubd, one module `kb-manage.ts`, owner device token only, else 403 before the body is read):
   `POST /v1/kb/entries/{retire,move,delete,restore}` and `GET /v1/kb/entries/:id/history`. Bodies carry a required non-empty `reason`
   and `confirm?`. Without `confirm` the answer is `{status: "preview", files, sections, entries[].restoreFrom}` and nothing is written.
   With `confirm: true` the route builds ONE writer-queue batch (so it is journal-atomic and prevHash-checked): a `versions/<id>/<ts>-<kind>.md`
   snapshot of the prior text, the file moves, `RETIRED.md`, and one `append` of `entry_managed` lines to `_den` `ledger/events.jsonl`.
   The queue's own post-step updates `_sections.json` membership and prunes emptied sections in the same turn.
2. **Ledger.** New event `entry_managed {action, entryId, domain, actor, reason, revision?, to?}`; `actor` is `<kind>:<id>` from the token.
   `entry_retired` also gains an optional `actor`. Curator events are unchanged and stay valid. The revision log (`changes.jsonl`) is not
   changed: the ledger line is the audit, and its `revision` names the restoring file.
3. **Retire** refuses an anchored entry (409, `details.kind: "anchored"`) unless `force`. **Delete** is the purge: only a retired entry
   (`not_retired` otherwise); a `versions/<id>/<ts>-purged.md` snapshot is kept, so it is restorable.
4. **Restore** takes `from: "retired"` or a `versions/<id>/<name>` name. A versions file comes back byte for byte; a retired file comes
   back as the live text (retire keys dropped, `status: live`). It refuses with 409 `details.kind` `id_clash` (a live entry has the id)
   or `anchor_clash` (another live entry holds the anchor). It writes its own `entry_managed` line.
5. **Move.** Within a workspace it rewrites `section:`. Across workspaces the writer queue requires `id == kb-<domain>-<suffix>` and
   `domain` equal to the folder, so the id CANNOT be kept: the 7-character suffix is kept and the prefix changes (`kb-a-xxxxxxx` becomes
   `kb-b-xxxxxxx`); a clash on the new id is `id_clash`. The preview says so in `notes`. (A deviation from "keeps the id".)
6. **CLI.** `hubd kb-retire` against a running hub now calls the retire route (one batch, reason "kb-retire" unless given). The
   `wolfpack-kb` `retire` and `reindex` verbs, which refused on a hub-owned store, now go through the hub with `packages/kb/src/hub-client.ts`.
   Credentials: `KB_HUB_URL` and `KB_OWNER_TOKEN`, else the `hubUrl` and `token` of workerd's `hub.json` (the file `workerd pair` writes).
   No new credential store. A paired worker token is not an owner: the hub answers 403 and the CLI says to set `KB_OWNER_TOKEN`.
   `reindex` posts `_registry.md`, `INDEX.md` and `_digest.json` of every domain to `/v1/kb/commits` with prevHash.
7. **Migration.** `hubd kb-migrate-retired --data-dir <dir> [--dry-run]` calls `migrateRetiredFromVersions` per declared domain. A real
   run needs the hub stopped (it takes the writer lock); the dry run reads only.

## Deferred

`kb section ...` management and `section:` moves of whole sections are not part of this task. The CLI verbs `move`, `delete`, `restore` are
not added (F3 owns CLI verbs); the SDK has `kb.retire`, `kb.move`, `kb.delete`, `kb.restore`, `kb.history`.
