# Threads and focus

Status: **in progress** (F13). This page is a stub until F13 ships; the routes below are already live in wolfd. It becomes the as-built description when feature F13 (wolfd threads and focus) ships.

Design and plan:

- [04-thread.md](../design/restructure/04-thread.md): the thread design.
- [verify/04.md](../design/restructure/verify/04.md): the check of that design against the code.
- [14-plan.md](../design/restructure/14-plan.md): the plan, with F13's place in it.

## What F13 will build

F13 gives wolfd one thread API, `/v1/threads/*`, with a single thread id per thread: the session merges into the thread, and the engine's conversation id stays internal to wolfd. A thread's focus (a workspace plus an optional item) replaces the binding file and the holder lookup. F13 also adds thread archive and per-type size reporting, a switch card and a scope card with a fixed precedence, the `thread.focus-changed` event and presence focus, an SDK thread watch that resumes from a `<boot>:<seq>` cursor, and a read-time lookup from old `conv-<id>` usage rows to thread ids.

As built so far: a thread's focus is read and set with `GET|PUT|DELETE /v1/threads/:id/focus` (ADR 0036; no `/bind`, the per-thread focus file replaces the binding file), and `PATCH /v1/threads/:id` changes `{tier, autoShip, color, closed}` in one call. wolfd emits `thread.focus-changed` and `thread.closed` on its activity stream and lists each thread's focus in its health presence rows (ADR 0037).
