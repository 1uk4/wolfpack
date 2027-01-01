// Calls through the SDK client (shared/sdk), plus the watch runner.
import type { ThreadDetail, ThreadEvent } from "@wolfpack/protocol";
import { sleep } from "./sleep";
import { FIRST_PAGE_CAP, type ThreadApi, type WatchState } from "./types";

export type { ResyncSignal, ThreadApi, ThreadFocus, WatchOptions, WatchState } from "./types";
export { createSdkThreadApi, type SdkClient } from "./sdk";
import { createSdkThreadApi, type SdkClient } from "./sdk";
export { createSettingsWriter } from "./settings";

export interface WatchRun {
  api: ThreadApi;
  id: string;
  onDetail(detail: ThreadDetail): void;
  onEvent(event: ThreadEvent): void;
  /** Connecting, live (the stream is open), reconnecting (waiting to reopen) or offline (it gave up). */
  onState?(state: WatchState): void;
  /** Called when the load or the stream fails for good; the run then ends. */
  onError?(error: unknown): void;
  /** Pause before a failed reload is retried; doubles per try. */
  retryDelayMs?: number;
  /** SDK source only: how long to wait for the first snapshot before reading the detail instead (default 3 s). */
  snapshotWaitMs?: number;
  /** Resume from this cursor (SDK source): the server replays only what was missed, and no first snapshot is awaited. */
  cursor?: string;
  onCursor?(cursor: string | undefined): void;
  since?(): string | undefined; // `WatchOptions.since`: what a reconnect snapshot has to cover
  signal: AbortSignal;
}

const RELOAD_TRIES = 3;

/** The first page: 25 messages. */
export const FIRST_PAGE = 25;

/**
 * The newest page of a thread: the larger of 25 messages and everything since the newest compaction (TH-10.4).
 * Older pages are read through `before` until a compaction marker is in hand, the start is reached or the cap is hit; `hasMore` is the last read's.
 */
export async function getNewestPage(api: ThreadApi, id: string): Promise<ThreadDetail> {
  const detail = await api.getThread(id, { limit: FIRST_PAGE });
  let messages = detail.messages;
  let hasMore = (detail as { hasMore?: boolean }).hasMore === true;
  while (hasMore && messages.length < FIRST_PAGE_CAP && messages[0] && !messages.some((m) => (m as { compaction?: unknown }).compaction)) {
    const older = await api.getThread(id, { limit: FIRST_PAGE, before: messages[0].id });
    if (older.messages.length === 0) {
      hasMore = false;
      break;
    }
    messages = [...older.messages, ...messages];
    hasMore = (older as { hasMore?: boolean }).hasMore === true;
  }
  return messages === detail.messages ? detail : ({ ...detail, messages, hasMore } as ThreadDetail);
}

/**
 * Follows a thread until `signal` aborts; nothing reaches a callback after. SDK source: no cursor, and the first snapshot builds the view. The detail (its own numbering)
 * is shown if a turn is replayed instead, or the stream is silent for snapshotWaitMs or fails first. /api source: reads first, and reloads on `resync`, with retries.
 */
export async function runThreadWatch(run: WatchRun): Promise<void> {
  const { signal } = run;
  const load = async (): Promise<void> => {
    const detail = await getNewestPage(run.api, run.id);
    if (!signal.aborted) run.onDetail(detail);
  };
  let snapshotSeen = false;
  let fellBack = false;
  const resumed = run.cursor !== undefined;
  let frameSeen = false;
  let changes = 0;
  // A resume is settled by any frame; a fresh open only by its snapshot.
  const settled = (): boolean => snapshotSeen || (resumed && frameSeen);
  // The stream is silent or failed: show the detail once. Dropped when a snapshot got there first or the run ended.
  // `report`: the stream is still silent, so a detail that fails (a bad status, a body that fails the schema) is the load failure and is reported.
  const fallBack = async (report: boolean): Promise<boolean> => {
    if (fellBack || settled() || signal.aborted) return false;
    fellBack = true;
    if (resumed) run.onCursor?.(undefined); // a resume that went quiet: the next attempt starts fresh
    try {
      let seen = changes;
      let detail = await getNewestPage(run.api, run.id);
      while (seen !== changes && !signal.aborted && !settled()) {
        seen = changes;
        const next = await getNewestPage(run.api, run.id).catch(() => undefined);
        if (!next) break; // the detail in hand is shown
        detail = next;
      }
      if (!signal.aborted && !settled()) {
        run.onDetail(detail);
        if (report) run.onState?.("live");
        return true;
      } // the stream is silent but the hub answered: not "Reconnecting"
    } catch (e) {
      if (report && !signal.aborted && !settled()) run.onError?.(e); // else the stream's own failure is what gets reported
    }
    return false;
  };
  // The stream being followed. A resume whose fallback detail is shown no longer trusts its stream: replayed deltas would land on a
  // view that already holds the finished message. It is aborted and the watch reopens without a cursor (one fallback per resume, so no loop).
  let inner = new AbortController();
  let reopen = false;
  signal.addEventListener("abort", () => inner.abort(), { once: true });
  const timer = run.api.snapshotFirst
    ? setTimeout(() => {
        if (!signal.aborted && !settled()) {
          if (!resumed) run.onState?.("reconnecting");
          void fallBack(!resumed).then((applied) => {
            if (applied && resumed && !signal.aborted) {
              reopen = true;
              inner.abort();
            }
          });
        }
      }, run.snapshotWaitMs ?? 3000)
    : undefined;
  try {
    run.onState?.("connecting");
    if (!run.api.snapshotFirst) await load();
    if (signal.aborted) return;
    let cursor = run.cursor;
    for (;;) {
      const events = run.api.watchThread(run.id, {
        signal: inner.signal,
        ...(cursor !== undefined ? { cursor } : {}),
        ...(run.onCursor ? { onCursor: run.onCursor } : {}),
        ...(run.since ? { since: run.since } : {}),
        onState: (s) => {
          if (!signal.aborted && !inner.signal.aborted) run.onState?.(s);
        },
      });
      try {
        for await (const e of events) {
          if (signal.aborted || inner.signal.aborted) break;
          frameSeen = true;
          if (e.type === "snapshot") {
            snapshotSeen = true;
            clearTimeout(timer);
          } else if (resumed) clearTimeout(timer);
          if (/^(turn-|card-|context-|message$)/.test(e.type)) changes++; // a detail read in flight may predate these: read again
          if (e.type !== "resync") run.onEvent(e);
          else if (!run.api.snapshotFirst) {
            for (let n = 0; n < RELOAD_TRIES && !signal.aborted; n++) {
              try {
                await load();
                break;
              } catch {
                await sleep((run.retryDelayMs ?? 1000) * 2 ** n, signal);
              }
            }
          }
          if (e.type === "turn-start" && !resumed && run.api.snapshotFirst) {
            clearTimeout(timer);
            void fallBack(true);
          }
        }
      } catch (e) {
        if (!(reopen && inner.signal.aborted)) throw e;
      } // the dropped resumed stream ending badly is not a failure
      if (!reopen || signal.aborted) break;
      reopen = false;
      cursor = undefined;
      inner = new AbortController(); // the resumed stream is dropped; the server's snapshot replaces the shown detail
    }
  } catch (e) {
    if (!signal.aborted) {
      if (run.api.snapshotFirst) await fallBack(false);
      if (!signal.aborted) {
        run.onState?.("offline");
        run.onError?.(e);
      }
    }
  } finally {
    clearTimeout(timer);
  }
}

const sdkApis = new WeakMap<object, ThreadApi>();
/**
 * The ONE thread api per client. The session registry keys a session on the api object, so the page and the floating bar
 * must receive the same instance; each building its own gave two sessions and a sent message never reached the page.
 */
export function sharedThreadApi(client: SdkClient): ThreadApi {
  let a = sdkApis.get(client as object);
  if (!a) sdkApis.set(client as object, (a = createSdkThreadApi(client)));
  return a;
}
