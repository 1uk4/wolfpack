# 0083: A reject or parked receipt never retires a topic

Status: accepted (work-wolfpack-HA48Idv, F9b-4)

## Context

Work item 64n2bO3 made the promote pass retire a topic quietly when the KB answered with a reject receipt, and made den reconcile archive it. 09-knowledge.md says plainly that "Memory retires the topic" does not close on a rejection: a reject is a decision about one body in one workspace, not proof that the topic is done. The owner signed the F9b spec on that line, so the newer rule replaces the 64n2bO3 behaviour.

## Decision

Memory retires a topic only on a create or merge receipt (with the existing quiet rule). This reverses the 64n2bO3 reject behaviour:

- **Reject.** The topic stays in the den. Its promote state records `receipt: reject`, `rejectedReason` and `rejectedHash` (the hash of the exact title and body). The same body is never sent again; an edited body has a different hash and is eligible. A routing marker is kept as before. Den reconcile reports the topic as `rejected` (with the reason) instead of archiving it, and its byte-cap handling is unchanged (a topic no create/merge receipt confirmed is evicted, never retired).
- **Parked.** The topic stays and is not sent again while parked. A parked topic with no session file (den-only) used to be skipped for good; it is now listed each pass and only its receipt is read, so a later create, merge or reject is recorded and the parked mark is cleared.
- **No loop.** A rejected body is filtered out of the next pass before it reaches promote, so a rejected topic costs one read per pass, not a re-send.

## Consequences

Rejected topics now stay in the den and in the prompt's pending list, with the reason, until the owner edits or removes them. `promote-pass.test.ts` (reject) and `den-reconcile.test.ts` (reject archives) changed with this decision; their commit message carries `test-change:` lines.
