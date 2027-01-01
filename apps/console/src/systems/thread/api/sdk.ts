// The thread reads over the SDK's typed /v1 client (shared/sdk). Resumes with `cursor` only: the SDK client sends it as Last-Event-ID.
import { mergeChildren } from "../model/children";
import type { V1Api } from "@wolfpack/client";
import type { SubagentSummary, ThreadEvent } from "@wolfpack/protocol";
import { backoffMs, sleep as realSleep } from "./sleep";
import { FIRST_PAGE_CAP, type ResyncSignal, type ThreadApi, type WatchOptions } from "./types";

/** The slice of the V1 client this wrapper uses. */
export type SdkClient = Pick<V1Api, "threads"> & Partial<Pick<V1Api, "attachments" | "frames" | "work">>;
// `attachments.bytes` exists on the real client; a test double that lacks it simply gets no readAttachment.

export interface SdkOptions {
  /** First delay before a cleanly closed stream is reopened; doubles while closes are empty, up to 30 s. */
  reopenDelayMs?: number;
  /** The wait between reopens (tests pass a recorder). */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** The clock used to time how long a stream stayed open (tests inject one). */
  now?: () => number;
}

/** A stream that closed sooner than this after opening is not a normal turn-end close: the reopen waits MIN_REOPEN_MS. */
const SHORT_STREAM_MS = 1000;
const MIN_REOPEN_MS = 250;
/** How long approveGraduations keeps looking for the wolf's graduation requests: a queued answer, the wolf's turn, then one filing per pick. */
const APPROVE_DEADLINE_MS = 30 * 60_000;
/** Poll every 2 s for the first two minutes, then every 15 s. */
const APPROVE_FAST_MS = 120_000;
/**
 * A request counts as answering a card only when the hub dated it this long after the wolf dated the card. The two clocks are
 * different machines': a request older than the card must not pass on skew, and one too close to tell stays in Needs you.
 */
const CLOCK_SKEW_MS = 5000;

export function createSdkThreadApi(client: SdkClient, options: SdkOptions = {}): ThreadApi {
  const base = options.reopenDelayMs ?? 1000;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? realSleep;
  return {
    snapshotFirst: true,
    listThreads: async (wolf) => (await client.threads.list(wolf ? { query: { wolf } } : undefined)).items,
    getThread: (id, opts) =>
      client.threads.get({
        path: { id },
        ...(opts?.limit || opts?.before
          ? {
              query: {
                ...(opts.limit ? { limit: opts.limit } : {}),
                ...(opts.before ? { before: opts.before } : {}),
              },
            }
          : {}),
      }),
    submit: (id, body) => client.threads.submit({ path: { id }, body: { threadId: id, ...body } }),
    abort: async (id) => {
      await client.threads.abort({ path: { id } });
    },
    withdraw: async (id, messageId) => {
      await client.threads.withdrawSubmission({ path: { id, messageId } });
    },
    update: (id, patch) => client.threads.update({ path: { id }, body: patch }),
    remove: (id) => client.threads.delete({ path: { id } }),
    compact: (id) => client.threads.compact({ path: { id }, body: {} }),
    getContext: (id) => client.threads.context({ path: { id } }),
    answerCard: (id, callId, answers) => client.threads.answerCard({ path: { id, callId }, body: { answers } }),
    approveGraduations: async (ids, wolf, raisedAt, signal) => {
      const work = client.work;
      const notBefore = Date.parse(raisedAt) + CLOCK_SKEW_MS;
      if (!work || Number.isNaN(notBefore)) return;
      const left = new Set(ids);
      // The wolf files each request when it reconciles the answer: look for them until the deadline.
      const started = now();
      const deadline = started + APPROVE_DEADLINE_MS;
      const opts = signal ? { signal } : undefined; // each call also has the client's own request timeout
      while (left.size && !signal?.aborted && now() < deadline) {
        try {
          const open = (await work.listRequests(undefined, opts)).requests.filter(
            (r) =>
              r.status === "pending" && r.kind === "graduate" && r.requestedBy.wolf === wolf && left.has(r.workId!) && Date.parse(r.requestedAt) >= notBefore,
          );
          if (open.length && !signal?.aborted) {
            try {
              const { results } = await work.decideRequests({ body: { decisions: open.map((r) => ({ id: r.id, action: "approve" as const })) } }, opts);
              // The call succeeds even when some decisions fail: only the `ok` ones are done.
              const done = new Set(results.filter((x) => x.ok).map((x) => x.id));
              for (const r of open) if (done.has(r.id)) left.delete(r.workId!);
              if (done.size < open.length) console.warn("approveGraduations: the hub refused a graduation request; retrying");
            } catch {
              console.warn("approveGraduations: deciding the graduation requests failed; retrying");
            }
          }
        } catch {
          // a failed list is retried on the next pass
        }
        if (left.size && !signal?.aborted) await sleep(now() - started < APPROVE_FAST_MS ? 2000 : 15_000, signal);
      }
    },
    skipCard: (id, callId) => client.threads.skipCard({ path: { id, callId } }),
    getThreadFocus: (id) => client.threads.getFocus({ path: { id } }),
    listChildren: async (id) => {
      let out: SubagentSummary[] = [];
      let cursor: string | undefined;
      for (let n = 0; n < 50; n++) {
        // every page, bounded
        const page = await client.threads.children({
          path: { id },
          ...(cursor ? { query: { cursor } } : {}),
        });
        out = mergeChildren(out, page.items as SubagentSummary[]);
        if (!page.next) break;
        cursor = page.next;
      }
      return out;
    },
    getLedger: async (id) => {
      try {
        return (await client.threads.ledger({ path: { id } })).entries;
      } catch (e) {
        if ((e as { code?: string }).code === "not_found") return null;
        throw e;
      }
    },
    ...(client.attachments && typeof client.attachments.uploadToThread === "function"
      ? {
          uploadAttachment: (threadId: string, file: File) =>
            client.attachments!.uploadToThread({
              path: { id: threadId },
              body: file,
              name: file.name,
              mime: file.type,
            }),
        }
      : {}),
    ...(client.frames && typeof client.frames.file === "function"
      ? {
          readFrame: (wolf: string, path: string) => client.frames!.file({ path: { name: wolf }, query: { path } }),
        }
      : {}),
    ...(client.attachments && typeof client.attachments.bytes === "function"
      ? {
          readAttachment: (threadId: string, id: string) =>
            client.attachments!.bytes({
              path: { id: threadId, attachmentId: id },
            }),
        }
      : {}),
    /**
     * Events of one thread. The SDK stream already reconnects with backoff on a drop and throws once it gives up: that failure is
     * surfaced here, not retried; only a clean close ([DONE] at turn-end, or idle) is reopened. A `resync` drops the cursor for a snapshot.
     */
    async *watchThread(id, opts: WatchOptions = {}): AsyncGenerator<ThreadEvent | ResyncSignal> {
      let cursor = opts.cursor;
      let idle = 0;
      const held = opts.since;
      const freshQuery = held
        ? () => {
            const since = held();
            return since ? { since } : { limit: FIRST_PAGE_CAP };
          }
        : undefined;
      while (!opts.signal?.aborted) {
        const openedAt = now();
        let frames = 0;
        let lost = false;
        for await (const e of client.threads.stream(
          { path: { id } },
          {
            ...(opts.signal ? { signal: opts.signal } : {}),
            ...(cursor !== undefined ? { lastEventId: cursor } : {}),
            ...(freshQuery ? { freshQuery } : {}),
            onEventId: (c) => {
              cursor = c;
              opts.onCursor?.(c);
            },
          },
        )) {
          if (frames++ === 0) opts.onState?.("live");
          if ((e as { type?: string }).type === "resync") {
            cursor = undefined;
            opts.onCursor?.(undefined);
            lost = true;
            break;
          }
          yield e as ThreadEvent;
        }
        if (opts.signal?.aborted) return;
        opts.onState?.("reconnecting");
        // wolfd holds an idle stream open, so a clean close that delivered frames (a turn ended) reopens at once: a turn that
        // starts next is live with no delay. Only a close with 0 frames backs off, so an older wolfd that still answers an idle
        // resume with an immediate [DONE] is never hot-looped.
        if (frames > 0 || lost) {
          idle = 0;
          // Never a tight loop: a stream that closed right after opening (a stale snapshot each time, or a resync) waits a floor delay.
          if (now() - openedAt < SHORT_STREAM_MS) await sleep(MIN_REOPEN_MS, opts.signal);
          continue;
        }
        idle++;
        await sleep(backoffMs(idle - 1, base), opts.signal);
      }
    },
  };
}
