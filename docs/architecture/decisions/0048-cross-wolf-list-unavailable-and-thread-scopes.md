# 0048: Cross-wolf thread list, thread scopes and offline answers

Status: accepted (work-wolfpack-RXFEwGT F15, work-wolfpack-OjA7xQV, work-wolfpack-37sAnH1)

## Decision

- `GET /v1/threads` without `wolf` fans out to every online machine and merges. Wolves that could not be asked appear in an additive optional field `unavailable: [{wolf, presence, error?}]`; existing consumers that read `threads` are unaffected, and a list never fails because one machine is down.
- Scopes: thread reads are `DEVICE_WOLF`, thread writes are `DEVICE_UP`; the dispatch refuses every worker-kind token (machine- and wolf-scoped) with 403 on relay routes, the cross-wolf list included, so a wolf token never sees other wolves' threads.
- An offline or asleep machine stays `503 engine_error` with `details.presence`, not a new error code. The SDK already treats it as retryable, and presence is data, not a failure kind. A head timeout or dead link is `504 machine_timeout` (a new code, since the cause is a machine that stopped answering, not one known to be away).
