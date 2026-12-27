# 0087: the "promote related topics?" card is deferred to the console work; the hub emits `work.done`

Status: accepted (work-wolfpack-HB90nJp, F9d; owner ruling 2026-12-03)

## Context

Doc 08 §6 says that when an item reaches done a "promote related topics?" card is raised, and that it never acts on its own. The cards belong to the console work (F16, F17).

## Decision

- F9d builds no card and no action. It only emits an event the card can use.
- New event `work.done {itemId, stage}` in the `work.*` set (`packages/protocol/src/v1/events.ts`). The hub emits it next to `work.stage-changed` when an item moves into a done stage (`shipped` or `live`) from a stage that is not done (`isDoneStage`, default phases). Moving between done stages emits only `work.stage-changed`. Additive: a client that does not know the type ignores it.
- The card itself, and the choice of which topics to offer, are left to F17.
