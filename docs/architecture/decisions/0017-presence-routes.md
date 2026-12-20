# 0017. Presence from one TTL store; the inventory routes are gone

Status: accepted (work-wolfpack-DIN2Jsr, feature F5). Amends [06. Contract](../../design/restructure/06-contract.md) section 3 only by adding the limits of `PUT /v1/presence/consoles/:id`, which the doc already lists.

## Context

Hub liveness came from three places: the link table, the inventory (report frames and console POSTs) and `live-state.ts`. A hung wolfd still showed online, and an offline machine showed nothing.

## Decision

1. One store (`packages/hubd/src/services/registry/live-state.ts`) holds link state, each machine's last report and console heartbeats. `GET /v1/presence`, `GET /v1/machines`, `GET /v1/wolves` and the SSE `presence.changed` event read it; `live-state.ts` is a thin view over it.
2. Liveness is computed, not stored: a machine is online while its link is up and its last report is younger than the TTL (90 s; consoles 45 s). A machine that expires or drops keeps its last report (wolves, focus) with state `offline` and `at` = last seen, for 7 days, then it is forgotten.
3. A wolf is online only if its machine is online and the report said online. workerd probes each wolfd (`/healthz`, as proxy.ts does): an unanswering wolfd is reported offline with no threads. workerd reports every 30 s, on welcome, on wolf add/remove, and within about a second of a wolf changing state.
4. Thread focus is carried in the report schema but workerd sends none until F13 supplies it.
5. A console writes its heartbeat with `PUT /v1/presence/consoles/:id` (token-bound row, body at most 4 KB, 409 `busy` when the store is full). Doc 06 section 3 lists this route (marked new in F5) without its limits; it replaces `POST /v1/inventory/report`, which cannot be kept.
6. **No inventory route remains**: `GET /v1/inventory` and `POST /v1/inventory/report` are removed with no shim. The console server reads `/v1/presence` and adapts it to the flat rows its panels already use (`presenceToInventory`), so the UI is unchanged.
7. A workerd older than this change sends reports without `wolves[]`: its wolves count as online by link alone (TODO(F18): remove with the old workers).
8. SSE gets one minimal event, `presence.changed {machine}`; clients re-read `/v1/presence`.

## Amendment (0109)

The three presence readers and staleness are set out in [0109](0109-presence-on-v1-one-store-three-readers.md). The remark that doc 06 omits `PUT /v1/presence/consoles/:id` is wrong: doc 06 section 3 lists it (marked new in F5); this record only adds its limits.
