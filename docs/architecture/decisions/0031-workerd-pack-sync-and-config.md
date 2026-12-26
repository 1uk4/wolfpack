# 0031. workerd pack sync, `local.yaml` extras and wolf config generation

Status: accepted (work-wolfpack-nDYafMa, work-wolfpack-CTbdME3, feature F12). Refines 03-pack.md §2 and §7.1 (frozen) and open question 7.

## Decision

1. **Pack cache.** workerd keeps the last `GET /v1/pack` body and its ETag in `<stateDir>/pack-cache.json` and sends `If-None-Match`. An unchanged revision writes nothing and restarts nothing.
2. **`local.yaml` carries a workerd-owned `worktree:` map** (per wolf `{root, autosquash}`), since the protocol's `LocalFile` is strict and protocol schemas are not changed in F12. workerd strips `worktree` before validating the rest against `LocalFileSchema`. Key locations use the existing `keyRefs`.
3. **Key mismatch is shown through the existing `keys[]`** of the workerd report entry (`present: false` for a slot the pack expects here but `keyRefs` does not name). No new protocol field; the gap is read by comparing pack and report.
4. **The worktree block has its own top-level key.** workerd writes `worktree: {root, autosquash}` and keeps `workspaces:` as the reads list. wolfd's `readWorkspacesConfig` (harness `wolfd/run.ts`, the one place that knows where the block lives) reads top-level `worktree:` first and still accepts the old `workspaces:` mapping; the engine schema lists `worktree` as a known key. F6 later re-points that one function (and `worktreeOf` in workerd) to workspace.yaml.
5. **Generation MERGES and is off by default** (`generateWolfYaml`, env `WORKERD_GENERATE_WOLF_YAML=1`). The generator owns a declared list of keys (`GENERATED_KEYS` in `pack/generate.ts`; a dotted entry such as `serve.port` owns one nested key, and the legacy alias `domains` is owned so it cannot conflict). Every other key of an existing file (`id`, `serve.socket`, `extensions`, `den`, ...) is preserved as is. Merging is deterministic: an identical second generation is byte-identical and rewrites nothing. The first rewrite of a hand-written file keeps it as `wolf.yaml.hand-written` (its comments are not carried over) and imports its worktree mapping into local.yaml once.
6. **A local.yaml edit re-applies the current pack** (polled, `localPollMs`, default 5 s): files regenerate and the same classifier runs with the same pack on both sides, so nothing restarts. A changed `cwd`, port or worktree takes effect at the wolf's next restart.
7. **The restart classifier is a table** (`CHANGE_RULES`), per wolf, comparing the previous and new revision; `reads` and `tools` are restart rows too because they reach the generated file. See workerd.md.

## Amendment (0108): F12-9

Machine add and remove shipped as `PATCH /v1/pack`, not `POST`/`DELETE /v1/machines/:id`. See [0108](0108-v1-route-surface-after-a2-and-strict-conformance.md).
