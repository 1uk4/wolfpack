# 0056: work-log and work-memory are kept, keyed to the thread focus

Status: accepted (work-wolfpack-gt3lPLi, F9c; owner signed 3 Dec 2026)

## Context

`packages/memory/src/work-log/work-log.ts` appends to a work record through the hub's `recordAppend`, and `packages/memory/src/work-log/work-memory.ts` keeps the work-scoped memory. Both learn which work item a thread is on from the binding, which today reaches them through `getBoundWork` in `packages/memory/src/consolidation/orchestrator.ts`. F9c moves filing onto the thread focus (`packages/memory/src/den/focus-file.ts`).

## Decision

Both modules stay. Only the place where they read the binding changes: it is re-keyed from the bound work item to the thread focus (`focus-file.ts`). The append path to the hub and the work memory content are unchanged.

## Alternatives rejected

- **Drop `work-memory.ts`.** A wider blast radius: everything that reads work memory would change in the same feature.
- **Leave both untouched until F18.** The two modules would keep reading a binding that filing by focus no longer uses, so the same thread would have two answers to "what is this thread on".

## Consequences

`getBoundWork` is no longer how these two modules find their work item. Their tests change only where they set up the binding.
