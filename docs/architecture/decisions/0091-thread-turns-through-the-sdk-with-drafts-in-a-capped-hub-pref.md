# 0091: thread turns go through the SDK, and unsent drafts live in one size-capped hub pref

Status: accepted (work-wolfpack-Ncuq4b7, F17b task 10)

## Context

Decision 0090 made the thread page read-only on the SDK. The page also has to send, steer, stop and answer cards. The old console did that through its own `/api` routes and kept composer drafts in the browser, so a draft started on the phone was gone on the Mac.

## Decision

- **Writes go through the SDK.** Send and steer use `threads.submit`, which steers when the thread is busy. Stop uses `threads.abort`. Cards use `threads.answerCard` and `threads.skipCard`. Close/reopen, colour, remove, compact and context read use `threads.update`, `delete`, `compact` and `context`. The `/api` fallback adapter (0090) has none of these, so the controls are hidden there.
- **The Enter key follows one table.** When the thread is busy and there is text, Enter steers. When it is busy with no text, Enter stops. When it is idle with text, Enter sends. Otherwise Enter does nothing.
- **Drafts:** unsent drafts are kept per thread in one hub pref, `console.composer-drafts`. The hub caps a pref key at 32 KB. When the map is over the cap, the oldest drafts are dropped first, and the newest is kept even when it alone is over.
- **Attachments:**
  - files upload as raw bytes to `POST /v1/threads/:id/attachments` and are read back through `GET /v1/threads/:id/attachments/:attachmentId`;
  - send stays disabled while any attachment is still uploading or has failed.
- **One write at a time** per control. The control is disabled while its write runs, and a failure shows in plain words. The page re-reads the thread after each of its own writes, because the hub sends no closed or thread-updated event yet.

## Consequences

- A draft follows the owner across devices. A burst of very long drafts can drop older ones.
- The SDK types `answerCard`/`skipCard` results loosely, so the console casts them. A typed card acknowledgement in the SDK would remove the cast.
- Live updates of close, colour or pins made elsewhere wait for the missing hub events.
