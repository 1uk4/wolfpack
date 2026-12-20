# 0025. Workspace shape as built: per-kind stages, free roles map, no path-bearing fields

Status: accepted (work-wolfpack-5VtaFVx, feature F6, batch A). Frozen docs: 01-workspace.md, 05-kinds-and-stages.md.

## Context

F6-3 put one versioned, validated shape per workspace on the hub (`packages/work/src/shape.ts`, `packages/hubd/src/services/workspaces/workspace-shapes.ts`). Three points differ from the frozen docs or are not yet settled.

## Decision

1. **Per-kind optional `stages` list.** A kind may name its own subset of the workspace's stages (the note kind carries `idea` and `cancelled`, as signed in F6 open question 1). Doc 05 gives one stage table per workspace. A kind without `stages` uses all of them. F6-8 reads the list for transitions.
2. **`roles` is a free wolf-to-role-string map for now.** Doc 01 says roles are derived from the pack's per-wolf role map and never edited in the file. The hub shape stores the map but does not yet check it against pack roles. F6-2 ties it to the pack roles and the role-to-permission table; until then the value is only checked to be a string.
3. **The hub shape has no title, area, standards or graduation fields.** They are path-bearing (standards, area) or belong to F6-6 (`workspace.yaml` loading, graduation config). The hub stores only kinds, stages, phases, placement, gates, adapter kind, capabilities and roles (doc 01: no content, paths or branch names).
