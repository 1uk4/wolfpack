# 0022. Memory plan route

Status: accepted (work-wolfpack-oieyRZL, feature F9a; design 08-memory.md section 5).

## Context

Design 08 asks for a preview of the next consolidation: its input tokens, estimated cost, which topics go in full, the size of the index
lines and the trigger state, before anything runs. It must call no model, change nothing, and its size must equal what the real call sends
(ADR 0021).

## Decision

- **Route.** `GET /v1/wolves/:name/memory/plan` (v1 and the wolfd legacy table `getMemoryPlan`, same path), SDK `memory.plan`. Served by
  `packages/harness/src/wolfd/memory/memory-plan.ts`. A pure read: no model call, no write, no event.
- **Same inputs as the live call.** It renders the prompt with `buildConsolidationPrompt`, the builder `consolidateToSessionTopics` uses:
  the durable session-topics location, the den-bound (untagged) observations of the batch the next run takes, the domain context from
  wolf.yaml `domains`, the wolf home (so an edited template counts) and the last-run marker. The batch follows the live triggers: at or over
  the threshold (`threshold`/`hybrid`) a run consolidates down to `poolTarget` (`overflowAbove`, exported from `consolidation.ts` so both use
  one function); otherwise (timer, manual) the whole pool. A test runs a real stubbed consolidation after the plan and asserts the plan's
  `input.tokens` equals the tokens that call sent.
- **Shape.** `MemoryPlanSchema` (protocol `v1/memory.ts`): `input` has `tokens`, `templateTokens` (everything not observation or topic:
  system prompt, template text, domain rules, framing), `observationTokens`, `fullTokens`, `indexTokens` and `marker` (`snapshot` | `none`).
  `topics` is a v1 page of `{id, title, mode, tokens}` sorted by id; `limit`/`cursor` (an offset string) page it and every scalar is
  identical on every page. `trigger` is `{mode, state, poolTokens, threshold, nextTimerAt}`; `state` is `running` while the memory
  extension's serializer holds a consolidation (`MemoryActions.consolidating()`, a counter around the serialized call), so it also fits a
  future async consolidate job; `disabled` for the `manual` trigger or no running memory; `due` when the pool is at the threshold under a
  threshold trigger; else `idle`. `nextTimerAt` is the extension's next interval tick (`MemoryActions.nextTimerAt()`), null when it runs no timer; an elapsed timer with a non-empty pool reads as `due`. `extract` is `null`,
  reserved for the extract pass (F13).
- **Cost is input only.** `costOf(model, inTokens)` (`packages/harness/src/memory/plan-cost.ts`) prices the input tokens through F10's
  `estimate()` (`@wolfpack/usage`, the pricer the usage ledger uses) for the model the consolidate step resolves to in the wolf's model table.
  The reply's size is unknown before the call, so output tokens are left out: the figure is a lower bound. An unpriced model answers
  `{state: "pending", usd: null}`.
- **Settings.** `liveConsolidate()` in the settings handler now fills the consolidate rows' `live` from the plan (input tokens and cost).
- **Paging of the existing reads.** `memory/session-topics` and `memory/observations` take optional `limit` and `cursor` (an offset) and
  answer `next` when a limit cut the list. With neither, the whole list comes back exactly as before. The SDK shim forwards `cursor` for both.
- **Offline.** The route is served by the wolf's machine; the hub does not cache a plan, so a machine that is down answers
  `machine_offline` (the `machineErrs` set on the v1 route).
- **Async consolidate job.** The coming consolidate job (202 `{jobId}`, `consolidating`/`lastConsolidate` status, `timeoutMs`, one automatic
  retry) fits without a change of shape: `running` comes from the serializer flag, and `attemptsMax` is 2: the index-only merge rerun (ADR 0021) can make a second call. `input.tokens` and `cost` size the first call only, so the worst case is up to twice that.

## Consequences

- Trigger, threshold and pool target come from the running daemon's memory config (`memoryConfig`, the values the extension was started with), not the current wolf.yaml: a PATCH applies on restart (ADR 0020). The file is the fallback when the host gives none. The domain context reads `KB_BASE` only when `KB_OPS` is set too, as the extension's `kbRoots` does, and a blind drop's aimed topics go in full, as the live retry does.
- The cost shown is the first call's. When the merge-safety rerun happens it is a second call with more full topics, so the real cost can be up to twice (`attemptsMax: 2`).
- A plan costs one pool read and one topic-store read; it takes no lock. A run that starts between the plan and the call can differ by
  the observations that arrived.
- The read-only `pipeline.consolidate*` catalog entries duplicated the editable `memory.*` ones; F9a-7 removed them and moved the console flows to the `memory.*` ids.
