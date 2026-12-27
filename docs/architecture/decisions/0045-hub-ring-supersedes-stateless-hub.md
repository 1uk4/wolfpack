# 0045: The hub keeps a per-thread resume ring

Status: accepted (work-wolfpack-RXFEwGT F15, work-wolfpack-EHbiSNe)

## Context

06-contract section 5 says the hub stores nothing for threads and that resume is the machine's job. In practice a console behind the hub reconnects often (phones, sleep), and each reconnect would reach the machine, which may be asleep or have restarted; many clients on one thread would each open their own upstream.

## Decision

- The hub keeps the last 200 frames per live thread, keyed by the machine's own `<boot>:<seq>` cursor (never renumbered), and serves a reconnect inside the ring itself.
- One shared upstream per live thread is fanned out to all subscribers. It closes `idleCloseMs` after the last subscriber leaves, and the ring goes with it.
- Outside the ring there are two cases. If the ring starts with a snapshot, the hub replays it and the frames after it. Otherwise it cancels and reopens the upstream without a cursor, and wolfd's fresh snapshot is the resync (every attached subscriber gets it). The hub never fabricates a snapshot.
- The ring is memory only, bounded, and a cache: losing it costs a snapshot, never data. The machine stays the source of truth, so "the hub stores nothing" still holds for anything that must survive.

## Consequence

Resume works while the machine is unreachable (inside the ring). The numbers are settings (`ringFrames`, `idleCloseMs`); see hub-relay.md.
