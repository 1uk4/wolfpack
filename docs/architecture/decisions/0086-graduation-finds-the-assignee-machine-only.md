# 0086: graduation finds the assignee's machine only; other holders are a follow-up

Status: accepted (work-wolfpack-HB90nJp, F9d; owner ruling 2026-12-03)

## Context

Doc 08 §12 says the hub asks "the machine or machines whose den holds topics sourced from the item". The hub keeps no list of which machines hold topics for an item. Today only the assignee's machine is asked (the busy check, decision 0069).

## Decision

- Discovery stays assignee-only. One function, `graduationHolders` (`packages/work/src/ship/graduation-holders.ts`), names the holder: the machine of the wolf the item is assigned to. An owner-assigned or unassigned item, or a wolf with no machine, has none. The busy check and the deferred promote (decision 0088) both call it.
- This deviates from 08 §12 ("machine or machines"). Machines that hold topics for an item they are not assigned to are not asked and are not promoted for.
- Follow-up, not in F9d: wolves announce the source items their den topics carry (for example in the observation push), the hub keeps a holder list, and `graduationHolders` returns every machine on it. Callers do not change.
