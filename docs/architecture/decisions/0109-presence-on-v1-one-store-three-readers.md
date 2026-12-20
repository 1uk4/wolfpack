# 0109: Presence on /v1: one store, three readers, online or offline by TTL

Status: accepted (work-wolfpack-K3xX2Sc, F17f lane C). Builds on 0017 and 0030.

## Context

The audit found presence served by `/v1/presence`, `/v1/activity/presence` and `/v1/pack/health`, and asked what each means. 0017 made the store; nothing said how the readers differ.

## Decision

- **One store, `packages/hubd/src/services/registry/live-state.ts`.** Link state, each machine's last report and console heartbeats. Everything below reads it; nothing probes.
- **Online or offline only.** A machine is online while its link is up and its last report is younger than 90 s; a console while its heartbeat is younger than 45 s. A wolf is online only if its machine is online and the report said so. `unknown` is in the schema but a wolf is not reported `unknown`.
- **What drives it:** workerd's presence frame over the link every 30 s, on welcome, on wolf add or remove and about a second after a wolfd changes state (0030); console heartbeats by `PUT /v1/presence/consoles/:id`. The `machine.online`, `machine.offline`, `wolf.state-changed` and `presence.changed` events are diffs of the store.
- **Staleness:** an expired or dropped machine stays listed `offline` with `at` = last seen, and its last wolves and focus, for 7 days, then is forgotten. A workerd that sends no `wolves[]` counts its wolves online by link alone (0017, until F18).
- **The three readers:**
  - `GET /v1/presence`: the full snapshot, `{machines, wolves, consoles, hub}`. The canonical read.
  - `GET /v1/pack/health`: the same store graded `ok`, `degraded` (event-loop lag over the threshold) or `down` (offline), with `ageS`; nothing is probed.
  - `GET /v1/activity/presence`: the caller's pack grouped by actor kind, to seed a console's live feed. It stays until F18, when it folds into `/v1/presence`.
- **Clients** take online state from `/v1/presence` or `presence.changed` plus a re-read. The workerd call to the console `/api/health` (audit) is a bypass that goes with the old console in F18.

## Consequences

A disagreement between the three routes is a bug in a reader, not a second source of truth.
