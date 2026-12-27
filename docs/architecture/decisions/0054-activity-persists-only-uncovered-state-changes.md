# 0054. Activity persists only state changes no ledger covers, in monthly files kept forever

Status: accepted (work-wolfpack-MfQN0Ui, feature work-wolfpack-wj8jsEO, F11; owner sign-off 3 Dec 2026).

## Context

The work and KB ledgers are already permanent. Activity history is read from them together with a new hub file.

## Decision

1. `ledger/activity.jsonl` holds only what no ledger records: `ACTIVITY_PERSISTED_VERBS` (`activity-record.ts`): bound, unbound, subagent-spawned, subagent-finished, contribution, shipped, needs-you, answered, work-handoff, work-reviewed, memory-observe, memory-consolidate, memory-promote, `curate-start` and `curate-done`.
2. Not persisted: active/idle flips, owner-viewing and wolf online/offline presence, `kb-read`, `kb-write` (the KB ledger), `work-touch` (the work ledger).
3. A record has a client-generated stable `id` (the dedupe key), `ts`, `verb`, `actor`, optional `target`, `workspace`, `domain`, `ref`, and `data` (the existing small detail object). No content, no dollars. Strict schema.
4. Files are monthly and never deleted; the size shows in Pack health as F11's own row (separate from F10's usage row); archiving is manual.
5. `POST /v1/activity` appends persisted records first, then publishes (task 8). `activity.recorded` and `graph.changed` are the event payloads (`v1/events.ts`).

## Consequences

The history reader merges three sources by (ts, id). Dedupe near a month boundary needs the tail of the previous file as well (task 7).
