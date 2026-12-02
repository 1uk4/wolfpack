# 0003 - Den-local KB files go through the writer queue as pseudo-domain `_den`

Status: accepted (work-wolfpack-jKEeTJ6, F8-4)

## Context
Doc 09 widens the writer queue allowlist to the sections file, the ledger and versions/. Commits are addressed as {domain, path} under `kb/base/domains/<domain>/`. versions/ lives there, but `_sections.json` (`<denLocal>/sections/`) and the ledger (`<denLocal>/ledger/events.jsonl`) are hub-global, den-local files, and on the hub denLocal is dataDir.

## Decision
- `versions/<id>/<name>.md` joins KB_COMMIT_PATH (same shape as KB_SYNC_PATH, no `..`).
- Reserved domain `_den` (KB_DEN_DOMAIN) takes only `sections/_sections.json` and `ledger/events.jsonl` (KB_DEN_PATH), resolved under roots.denLocal, which must equal dataDir. `_den` takes no other path, and den paths take no other domain. It needs no domains.yaml entry. The domain/path pairing is enforced in the per-change schema (`KbChangeSchema`), so every parser gets it, and again by the hub's confinement.
- `sections/_sections.json` is a whole-file change with the usual prevHash CAS; it must parse as a JSON array.
- The ledger is append-only. Whole-file create/update/delete of `ledger/events.jsonl` is rejected. The change op is `{op: "append", domain: "_den", path: "ledger/events.jsonl", lines: string[]}`: each line is one JSON ledger event (it must pass KbEventSchema, no newline), at most 500 lines and 1 MiB per op. No prevHash: appends commute.
- Ledger order inside a batch: the events the batch derives from its own entry changes come first (change order), then the append ops' lines (change order), as one contiguous run. The journal records the ledger offset and the exact bytes, so a crash or failure rolls the whole run back by offset (a later append by another writer is left alone, as before).
- A batch may mix entries/, versions/, `_den` sections and ledger append changes. It is crash-atomic as a whole (one journal).
- Revisions and kb.changed concern synced domain files only. `_den` files never get a revision, a `kb-rev/_den` directory or a kb.changed event: the commit response's `domains` lists synced domains only, and the revision log skips `_den` explicitly. versions/ files get revisions like entries.

## Consequences
The curator still writes these through kb.exclusive; moving it onto the queue is later F8 work. F8-8 management writes (entry move + versions snapshot + ledger event) fit in one batch. The ledger read cache needs no invalidation after an append (same inode, size grows); rollback still invalidates it.
