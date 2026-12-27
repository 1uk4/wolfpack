# 0055: the per-session topics tier is left as is

Status: accepted (work-wolfpack-gt3lPLi, F9c; owner signed 3 Dec 2026)

## Context

F9c files observations by thread focus into three places: a workspace's topics, the pack's topics and the inbox. Memory also keeps a per-session topics tier (`packages/memory/src/session/memory.ts`: `readTopics`, `writeTopic`, `readEvictedTopics`, `readJourney`), read by `consolidate.ts`, `absorbed.ts` and `promote-pass.ts`. The question was whether filing by focus should absorb it.

## Decision

The session topics tier stays as it is. It remains one extra read path beside the three filing places; filing by focus does not read from it or write to it differently.

## Alternatives rejected

- **Fold it into workspace or inbox by session focus.** A session can span several focuses, so each topic would need a destination and the existing session files would need migrating. More migration for no gain in what the wolf can read.
- **Retire it after consolidate.** The tier holds the session journal (`readJourney`); retiring it would lose that record.

## Consequences

Consolidate, absorbed and the promote pass keep reading session topics exactly as before. Any later change to the tier is its own decision.
