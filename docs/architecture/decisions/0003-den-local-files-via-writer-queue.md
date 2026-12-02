# 0003 - Den-local KB files go through the writer queue as pseudo-domain `_den`

Status: accepted (work-wolfpack-jKEeTJ6, F8-4)

## Context
Doc 09 widens the writer queue allowlist to the sections file, the ledger and versions/. Commits are addressed as {domain, path} under `kb/base/domains/<domain>/`. versions/ lives there, but `_sections.json` (`<denLocal>/sections/`) and the ledger (`<denLocal>/ledger/events.jsonl`) are hub-global, den-local files, and on the hub denLocal is dataDir.

## Decision
- `versions/<id>/<name>.md` joins KB_COMMIT_PATH (same shape as KB_SYNC_PATH, no `..`).
- Reserved domain `_den` (KB_DEN_DOMAIN) with paths `sections/_sections.json` and `ledger/events.jsonl` (KB_DEN_PATH), resolved under roots.denLocal, which must equal dataDir. `_den` takes no other path, and den paths take no other domain. It needs no domains.yaml entry.
- Same checks as any change: CAS prevHash, journal with prior bytes, symlink/dir confinement. `_sections.json` must parse as a JSON array.
- Revisions and kb.changed ignore `_den` (den-local, never synced); versions/ files get revisions like entries.

## Consequences
The curator still writes these through kb.exclusive; moving it onto the queue is later F8 work. A whole-file ledger commit does not use the append rollback; its journal prior bytes restore it.
