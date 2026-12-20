# 0030. workerd reports presence in one `report` frame that still carries `entries`

Status: accepted (work-wolfpack-wW99nxl, feature work-wolfpack-Uf2EpVn, F12).

## Context

pack.md section 3 describes one presence frame per machine: `{machine, wolves: [{name, state, threads: [{id, focus}]}]}`. F5 built the hub side (decision 0017): the existing link frame `report` already carries `wolves[]`, and the hub stores it in the presence store. The same frame also carries `entries` (workerd and wolfd versions, key presence, busy, transport, update state, the machine's console row), which the Pack panel reads. A `report` replaces the machine's stored entries, so a frame with `entries: []` would blank those facts.

## Decision

1. workerd has one presence reporter (`packages/workerd/src/services/presence.ts`, formerly `wolfd-probe.ts` with `createInventoryReporter`). It probes each wolfd (`/healthz`, as `proxy.ts` does); an unanswering wolfd is offline with no threads. There is no separate inventory reporter.
2. It sends one `report` frame over `/v1/link`: on welcome (when the welcome advertises `inventory`), on wolf add/remove, within about a second of a wolf changing state, and every 30 s. The interval is configurable (`presenceEveryMs` in the run options; default 30 s). Outbox lanes stay on HTTP (spec open question 1, default a).
3. **Deviation:** the frame still carries `entries`, built by a helper inside the presence module, until the Pack facts above are re-homed in a later feature. Dropping them now would regress the Pack panel. The hub keeps accepting them (additive until F18). Whoever re-homes them (F16 console, or F18 when the legacy paths go) removes the entries builder and sends `entries: []`.
4. `machine` is not in the frame: the hub takes it from `hello`.
5. `threads` is empty until F13 supplies thread focus.
