# 0090: thread reads go through the SDK with `cursor` only, and a hub pref selects the old routes as a fallback

Status: accepted (work-wolfpack-dsLTZml, F17b task 9)

## Context

The old console reads threads through its own `/api/threads` routes and resumes a watch with the deprecated numeric `from`. The new console (`apps/console/src/systems/thread`) talks to the hub only through the SDK. The spec left the home of the fallback switch open (pref or build flag).

## Decision

- The thread system reads through the SDK's typed `/v1` client: list, get, focus and the thread stream. The console resumes a watch with `cursor` (the opaque `<boot>:<seq>` of the last frame, sent as `Last-Event-ID`) and never sends `from`. The SDK's own `from` handling stays as it is; it is not the console's to remove.
- A dropped or finished stream is reopened from the last cursor seen. A `resync` from the stream, or a snapshot, rebuilds the view from a refetch of the thread; events at or below the folded id are dropped.
- The fallback switch is the hub pref `console.thread-source`: `"sdk"` (default, also for any other value) or `"api"`. `"api"` selects a read-only adapter over the old console's `/api` thread routes. That adapter is one file (`api/fallback.ts`), the only file of the system that may name `/api/`, and F17c removes it with the pref.
- A guard test over the git-tracked files of the system pins three rules: no `from=`, no import from `src/server` or `app/`, no `/api/` outside the fallback file.

## Consequences

- Nothing is added to `app/api` or `src/server`; the old console keeps working until F18.
- Sending, cancelling and answering cards stay out of this step (task 10); the cards show read-only.
- The pref is read once when the page opens; changing it takes effect on the next load.
