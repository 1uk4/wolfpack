# 0021. Index-line consolidation

Status: accepted (work-wolfpack-uHwtXea, feature F9a; design 08-memory.md section 5).

## Context

Every consolidation call resent the whole topic store as its "existing topics" section (55-75% of the memory pipeline's spend). Design 08
says the call sends changed topics in full plus one index line per untouched topic, so the den cannot gain duplicates. Nothing recorded
what had changed since the last run.

Two code paths build that section. The live one is the daemon's `consolidatePool` (`packages/memory/src/consolidation/consolidation.ts`): session
mode (`consolidateToSessionTopics`, what `extensions/wolfpack-memory/unified.ts` runs) and the legacy pool-to-den mode (the fallback in
`packages/harness/src/index.ts`). The third copy, `createOrchestrator` in `packages/memory/src/consolidation/orchestrator.ts`, has no caller outside
tests (pi parity); it now uses the shared renderer with every topic in full.

## Decision

- **One renderer.** `renderExistingSection(topics, changed, emptyText)` in `@wolfpack/memory` is the only place the section is built.
  `changed === null` renders every topic in full, byte-identical to the old prompt.
- **Marker.** `<den>/memory/consolidate-state.json` is `{scopes: {<scope>: {at, hashes: {<topic id>: sha256}}}}`, written atomically only
  after a consolidation succeeded (on the legacy path, after the pool was settled), from the topic state after the run (our own writes
  included). The scope is `den` for the legacy pool to den path and `session:<sessionId>` for a session's topics, so one session's run never
  hides topics from another session or from the legacy path. A write replaces only its own scope. The hash covers every parsed field of the
  topic (frontmatter and body), keys sorted at every depth. A topic is *changed* when it is not in its scope's marker or its hash differs.
- **No marker for the scope (first run, unreadable file, old file shape) means every topic in full**, today's prompt. A failed run writes nothing, so the old marker stays.
- **A blind drop is all-or-nothing and bounded.** In session mode (no per-observation mapping) a run that dropped a write as blind
  writes none of its actions and keeps the whole batch in the pool, so nothing is folded into topics twice. The scope's marker entry
  records a consecutive-blind-drop count and the topic ids the model aimed at. The next run for that scope sends those topics in full, so
  the model can merge into them legitimately. If the retry is blind again (count reaches 2), the non-blind actions are applied, the batch
  is archived as usual, the dropped ids are logged, and the count resets. Nothing is lost: each blind write's content is saved as a new
  topic (`<target>-unmerged`, numbered if taken) whose summary and body say it was meant for the target topic, and the count of kept
  writes is logged. The aimed topic's body stays as it was; a later run sees both topics and can merge them. Any successful run rewrites the marker entry, which also resets
  it. The legacy path keeps observations through its `[oN]` sources.
- **Index line:** `- <id> — <title>: <summary>`, sorted by id. A topic without a summary uses its first non-empty body line cut to 160
  characters, else `(no summary)`. The index block opens with a header saying these topics exist, are unchanged, have their bodies omitted,
  must not be duplicated, and that a merge into one is re-sent in full.
- **Index-only merge rule.** If the model's answer writes (update, merge or create with that id, or `mergeTargetId`) a topic that was sent
  index-only, the call is repeated once with those topics in full and the second answer replaces the first. A write still aimed at an
  index-only topic after that is dropped and reported through progress; a body the model never saw is never overwritten.
- **Pure builder.** `buildConsolidationPrompt({wolfDen, sessionTopics?, observations, domainCtx?, forceFull?})` returns
  `{system, prompt, full, index, tokens}` with no model call and no write, and is what the call uses. The plan route (F9a-5) calls it to
  count the same tokens (chars / 4, as the pool counts them).
- Filing, promote and the `work:` refusal are untouched.

## Consequences

- A rerun costs a second call; it only happens when the model merges into an untouched topic.
- Hashing reads the topic files each run (cheap next to the model call).
- Legacy mode plans from the den as it is on disk; its reconcile step (absorbed topics archived) runs just before the real call, so a plan
  may list a topic the call then drops.
