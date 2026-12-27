# 0090: thread reads go through the SDK with `cursor` only, and a hub pref selects the old routes as a fallback

Status: accepted (work-wolfpack-dsLTZml, F17b task 9)

## Context

The old console reads threads through its own `/api/threads` routes and resumes a watch with the deprecated numeric `from`. The new console (`apps/console/src/systems/thread`) talks to the hub only through the SDK. The spec left the home of the fallback switch open (pref or build flag).

## Decision

- The thread system reads through the SDK's typed `/v1` client: list, get, focus and the thread stream. The console resumes a watch with `cursor` (the opaque `<boot>:<seq>` of the last frame, sent as `Last-Event-ID`) and never sends `from`. The SDK's own `from` handling stays as it is; it is not the console's to remove.
- Snapshot first. On the SDK path the first watch opens without a cursor and the snapshot the relay sends builds the view wholesale; the console does not read `getThread` there and never seeds the reducer from the detail's numeric `lastEventId`, which need not share numbering with stream ids. `getThread` is called only for the `/api` fallback (which has no snapshot). A later snapshot replaces the view; events at or below the folded id are dropped.
- One reconnect layer. The SDK stream already reconnects with backoff on a drop and throws after 8 failures; the console surfaces that failure (badge: Not connected) and does not retry it. The wrapper only reopens from the cursor after a clean close ([DONE] at turn-end, or an idle close), waiting 1 s that doubles per empty close up to 30 s and resets when a frame arrives. A `resync` drops the cursor so the reopen gets a snapshot. On the `/api` path a `resync` reloads the thread, retrying a failed reload with backoff without ending the watch.
- The badge says Live only once the stream is open, and Reconnecting while it waits to reopen.
- The fallback switch is the hub pref `console.thread-source`: `"sdk"` (default, also for any other value) or `"api"`. `"api"` selects a read-only adapter over the old console's `/api` thread routes. That adapter is one file (`api/fallback.ts`), the only file of the system that may name `/api/`, and F17c removes it with the pref.
- A guard test over the git-tracked files of the system pins three rules: no `from=`, no import from `src/server` or `app/`, no `/api/` outside the fallback file.

## Consequences

- Nothing is added to `app/api` or `src/server`; the old console keeps working until F18.
- Sending, cancelling and answering cards stay out of this step (task 10); the cards show read-only.
- The pref is read once when the page opens; changing it takes effect on the next load.

## Update (F18)

The `console.thread-source` pref and the `/api` thread source are removed (work-wolfpack-2yRW1b6), and the old console's `/api` thread routes with it (work-wolfpack-xiXM3WO). Threads read only through the SDK; the rest of this record is history.
