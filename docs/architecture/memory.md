# Memory

Status: stub, opened by F9a (`work-wolfpack-E5y7mPW`, feature `work-wolfpack-2sstoGX`). F9a fills this page in as it builds; F9a-7 makes it the as-built view.

This page will describe the memory system as built: the memory settings and their live size and cost, the consolidation plan preview, index-line consolidation, the editable prompt templates and the SDK methods that reach them. The design lives in the restructure docs, which are frozen:

- [08. Memory](../design/restructure/08-memory.md): the source for everything below.
- [09. Knowledge](../design/restructure/09-knowledge.md): the boundary with the KB.
- [10. Usage](../design/restructure/10-usage.md): `estimate()` for plan costs.

Where the code deviates from those docs, the reason is recorded in `docs/architecture/decisions/NNNN-short-title.md`. See also [Knowledge](knowledge.md).

## Sections of doc 08 and their state

| Doc 08 section | State |
|---|---|
| 1. Today (observe, consolidate, work record, promote, distill, graduation) | Exists today. The daily promote pass is pinned by `extensions/wolfpack-memory/daily-pass.integration.test.ts` (`work-wolfpack-5E9GeUV`): once per UTC day, only after an auto-consolidate (threshold or timer). |
| 2. The library and `KbPort` | Not built yet; contribution contract is F9b. |
| 3. Data model and filing | Not built yet; filing by focus is F9c. |
| 4. Machine and hub | Not built yet; the machine route answers `machine_offline` (planned in F9a-3, F9a-5). |
| 5. Settings | Not built yet; planned in F9a-3. Today's keys live under `memory.consolidation.*` in `wolf.yaml`. |
| 5. Plan preview (`GET .../memory/plan`) | Not built yet; planned in F9a-5. |
| 5. Consolidation sends changed topics plus index lines | Not built yet; planned in F9a-4. Today consolidation resends every topic body. |
| 6. Prompts as editable templates with reset | Not built yet; planned in F9a-6. |
| 6. Thread end | Not built yet; extract is F13. |
| 7. Memory and KB contract | Not built yet; F9b. |
| 8. The work-topic rule | Exists today (the `work:` refusal stays unchanged). |
| 9. Curator merge findings | Not built yet; F9b and later. |
| 10. The topic index | Not built yet; planned in F9a-4. |
| 11. Record tidy at graduation | Not built yet; F9d. |
| 12. Graduation flow and offline behaviour | Not built yet; F9c and F9d. |
| 13. Decisions | Design only. |
