# 0020. The memory settings surface

Status: accepted (work-wolfpack-2qhqTAB, feature F9a, work-wolfpack-2sstoGX).

## Context

Design 08 §5 names six memory settings (observe, consolidate, record, promote, extract, budget). Today's behaviour lives in
`memory.*` keys of wolf.yaml with defaults repeated in several places (harness config, wolfd fallbacks, the memory extension). An existing
wolf.yaml must behave exactly as before.

## Decision

- **Mapping** (setting → wolf.yaml key, default):

  | Setting | Key | Default |
  |---|---|---|
  | observe | `memory.observe` (new) | `true` |
  | consolidate.trigger | `memory.consolidation.trigger` | `hybrid` |
  | consolidate.threshold | `memory.consolidation.threshold` | 20000 tokens |
  | consolidate.interval | `memory.consolidation.interval` | `4h` |
  | consolidate.poolTarget | `memory.consolidation.poolTarget` | 10000 |
  | consolidate.maxTopics | `memory.consolidation.maxTopics` | 40 |
  | consolidate.send | fixed, not a key | `changed+index` |
  | record.mode | `memory.record.mode` (new; `memory.workLog` stays its older name, `record.mode` wins) | `append` |
  | promote.auto | `memory.promote.auto` (new) | `false` |
  | promote.dailyPass | fixed, read-only | `true` |
  | extract.onThreadEnd | `memory.extract.onThreadEnd` (new, stored only) | `false` |
  | budget | pack.yaml `wolves.<name>.budget` (F5) | none |

- **One reader.** `resolveMemorySettings` (engine `wolfconfig/memory-settings.ts`) returns value, default and source for each key.
  The memory extension, wolfd's fallbacks and the settings route read through it, and the defaults come from the single
  `DEFAULT_CONSOLIDATION` constant. An old wolf.yaml gives the numbers it always did (pinned by a worked example).
- **`observe: false`** makes the observer hook return before it reads anything. `record.mode` reaches the existing `workLog` option.
- **PATCH goes through the existing writer.** `PATCH /v1/wolves/:name/memory/settings` maps the patch onto dotted keys and calls
  `WolfSettingsStore.write`, the one wolf.yaml writer (backup, validation, atomic write). No second writer. The patch schema is strict:
  an unknown field, `consolidate.send`, `promote.dailyPass` and `budget` are refused as `invalid_request` naming the field.
  The writer's etag is honoured through `If-Match` (a mismatch answers `conflict`, as `PUT /settings` does); without it the write applies to the file as it is.
- **Applies on restart.** There is no hot reload. The answer carries `appliesOn: "restart"`. The settings view shows the file's values
  (what is configured); the plan and the consolidate rows' `live` size use the config the daemon is running (`memoryConfig`, read at start),
  falling back to the file when the host passes none (ADR 0022). So after a PATCH the plan keeps describing the running behaviour until restart.
- **`send` is fixed.** Consolidation sends changed topics in full plus an index line for the rest (F9a-4); it is shown, never patchable.
- **Budget lives in the pack.** The view shows `budget: {value, source: "pack"}`; it is written through the pack, never here. wolfd has no
  access to pack.yaml, so a direct wolfd call answers `budget.value: null` (`readPackBudget()`) and the SDK shim overlays the pack's value: after the memory settings call it reads
  `GET /v1/wolves/:name` and puts `wolf.budget` (F5's `PackBudgetSchema`) into `budget.value`, in both the GET and the PATCH answer. Mode `none`
  (the pack default) reads as `null`. If the pack read fails the view stays as wolfd sent it. The value is read-only here.
- **`promote.auto` vs the daily pass.** The pinned daily promote pass is not controlled by `promote.auto` and runs exactly as today.
  `promote.auto` governs only promotion beyond the daily pass (none exists yet), so it is stored and shown. Finding: only the
  threshold and timer auto-consolidates run the daily pass; the manual HTTP consolidate does not. This is pinned by
  `extensions/wolfpack-memory/daily-pass.integration.test.ts`.
- **Live size per setting** (`live: {tokens, costUsd, costState}`; tokens use the pool's estimator, characters / 4): observe → pool tokens;
  record → den topic tokens; promote.auto → tokens of promotable den topics; consolidate.send → `liveConsolidate()`, pending until the plan
  (F9a-5) fills it; extract → pending; other consolidate keys → none.
