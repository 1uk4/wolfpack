# 0031. workerd pack sync, `local.yaml` extras and wolf config generation

Status: accepted (work-wolfpack-nDYafMa, work-wolfpack-CTbdME3, feature F12). Refines 03-pack.md §2 and §7.1 (frozen) and open question 7.

## Decision

1. **Pack cache.** workerd keeps the last `GET /v1/pack` body and its ETag in `<stateDir>/pack-cache.json` and sends `If-None-Match`. An unchanged revision writes nothing and restarts nothing.
2. **`local.yaml` carries a workerd-owned `worktree:` map** (per wolf `{root, autosquash}`), since the protocol's `LocalFile` is strict and protocol schemas are not changed in F12. workerd strips `worktree` before validating the rest against `LocalFileSchema`. Key locations use the existing `keyRefs`.
3. **Key mismatch is shown through the existing `keys[]`** of the workerd report entry (`present: false` for a slot the pack expects here but `keyRefs` does not name). No new protocol field; the gap is read by comparing pack and report.
4. **The worktree block and `workspaces:`.** wolfd reads the worktree block only from a *mapping* under `workspaces:`, while the KB reads list is also `workspaces:` (a list). A generated file cannot hold both there. When a wolf has a worktree block, the generator writes the reads under the legacy alias `domains:` (the engine still reads it; it logs a legacy-name warning) and the block under `workspaces:`. Without a block it writes the list as before. F6 moves the block to workspace.yaml; then this branch goes away.
