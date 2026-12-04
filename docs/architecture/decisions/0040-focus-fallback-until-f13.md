# 0040: The bound item comes from the SDK thread focus, with the local binding as fallback until F13

Status: superseded by [0036](0036-focus-replaces-the-binding-file.md) (was accepted, work-wolfpack-21OnVFV, F14-3). 0036 removes the binding file with no fallback and no migration, so the fallback below never ships. The rest is kept as history.

## Context

The spec says a task tool's default item is the thread's focus, read through the SDK (`GET /v1/threads/:id/focus`, set and cleared with `PUT` and `DELETE`). The hub does not serve those routes yet: F13 owns them, and today the SDK answers every focus call with a typed `unavailable` error naming F13, before any request leaves the process.

## Decision

- `extensions/wolfpack-memory/focus.ts` holds one helper, `resolveFocus`: it asks the SDK for the thread's focus, and answers from it when the hub holds one.
- Any failure of the lookup (`unavailable` from F13, an unreachable hub) or an empty focus falls back to the local binding file. The error never reaches the model.
- `task_bind` and `task_unbind` still write the local binding, then tell the SDK (`setFocus`, `clearFocus`). A failure of that call is ignored, so a wolf behaves the same before and after F13.
- The mirror is best-effort: a dropped `setFocus`/`clearFocus` leaves the local binding and the SDK focus apart, and F13 must reconcile them.
- Subagents and calls with no conversation id never ask the SDK: they keep today's behaviour (no binding).
- When F13 lands, the fallback is dead code behind a working focus; removing it is a follow-up, not part of F13.

## Consequences

Bound-item defaults, `task_query {current: true}` and the heads-up lines read one function, so the switch to the hub's focus needs no change in the tools. The local binding stays the source of truth for the conversation lineage, the unbound notice and the memory tags until F13 decides otherwise.
