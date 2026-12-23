/**
 * Rig convenience over the v1 SDK: `wolfApi(url)` is `createV1Client` plus the few calls the wolfd and memory test rigs make
 * all the time (read a thread, submit, watch one turn, list threads, upload an attachment). Everything else goes through `.v1`.
 * Returns v1 response types. Imported only by tests and test rigs; not part of the shipped surface.
 */
import { createV1Client, type V1Api, type V1ClientOptions } from "@wolfpack/client";
import type { CardAnswers, ThreadEvent as ProtocolThreadEvent } from "@wolfpack/protocol";

type Threads = V1Api["threads"];
type TurnEvent = Exclude<ProtocolThreadEvent, { type: "snapshot" }>;

interface WatchTurnOptions {
  /** Resume point (`Last-Event-ID`), the cursor of the last frame seen. */
  cursor?: string;
  /** Ms to wait for the turn to end before failing. Default 60000. */
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Called with each snapshot baseline frame as it arrives (snapshots are never yielded). */
  onSnapshot?: (snapshot: Extract<ProtocolThreadEvent, { type: "snapshot" }>) => void;
}

export interface WolfApi {
  v1: V1Api;
  getThread(id: string, query?: { limit?: number; before?: string }): ReturnType<Threads["get"]>;
  listThreads(wolf: string, opts?: { all?: boolean; archived?: boolean }): Promise<Awaited<ReturnType<Threads["list"]>>["items"]>;
  submit(id: string, input: string, opts?: { whenBusy?: "steer" | "followUp" | "reject"; attachments?: { id: string }[] }): ReturnType<Threads["submit"]>;
  /**
   * The events of ONE turn. The stop rule, held here once: snapshot baselines are skipped, every other event is yielded, and the
   * generator returns right after the first `turn-end` . A stream that ends without one throws. A turn that has not ended after
   * `timeoutMs` throws "watchTurn timed out" (never returns quietly), and a caller `signal` abort (even a pre-aborted one) ends it silently.
   */
  watchTurn(id: string, opts?: WatchTurnOptions): AsyncGenerator<TurnEvent>;
  createThread(
    wolf: string,
    body: { kind: "home" } | { kind: "feature"; workItemId: string; firstPrompt?: string; openerThreadId?: string },
  ): ReturnType<Threads["create"]>;
  /** The thread's children (one page, `items`). */
  listChildren(id: string, opts?: { all?: boolean }): Promise<Awaited<ReturnType<Threads["children"]>>["items"]>;
  /** A subagent thread's ledger entries, oldest first. */
  getLedger(id: string): Promise<Awaited<ReturnType<Threads["ledger"]>>["entries"]>;
  /** Paged-card calls, positional like the console's card actions; each is one v1 route. */
  cards: {
    answer(id: string, callId: string, answers: CardAnswers, tool?: string): ReturnType<Threads["answerCard"]>;
    save(id: string, callId: string, page: number, answers: CardAnswers, opts?: { goto?: number; stepsKey?: string }): Promise<unknown>;
    note(id: string, callId: string, note: { text?: string; attachments?: string[] }): Promise<unknown>;
    submit(
      id: string,
      callId: string,
      body?: { answers?: CardAnswers; tool?: string; note?: { text?: string; attachments?: string[] }; stepsKey?: string },
    ): ReturnType<Threads["submitCard"]>;
    bindText(
      id: string,
      callId: string,
      qid: string,
      text: string,
      attachments?: string[],
      multi?: { picked: string[]; others: string[] },
      stepsKey?: string,
    ): Promise<unknown>;
    skip(id: string, callId: string): ReturnType<Threads["skipCard"]>;
  };
  uploadAttachment(id: string, data: Uint8Array | Blob, opts: { mimeType: string; name?: string }): ReturnType<V1Api["attachments"]["uploadToThread"]>;
}

export function wolfApi(baseUrl: string, opts: Partial<V1ClientOptions> = {}): WolfApi {
  const v1 = createV1Client({ baseUrl, skipRequestValidation: true, ...opts }); // rigs test the server's own validation;
  return {
    v1,
    getThread: (id, query) => v1.threads.get({ path: { id }, ...(query ? { query } : {}) }),
    async listThreads(wolf, o = {}) {
      const query = { wolf, ...(o.all ? { all: "1" as const } : {}), ...(o.archived ? { archived: "1" } : {}) };
      return (await v1.threads.list({ query } as never)).items;
    },
    submit: (id, input, o = {}) =>
      v1.threads.submit({
        path: { id },
        body: { input, whenBusy: o.whenBusy ?? "reject", ...(o.attachments?.length ? { attachments: o.attachments } : {}) } as never,
      }),
    async *watchTurn(id, o = {}) {
      if (o.signal?.aborted) return;
      const ctl = new AbortController();
      let timedOut = false;
      let ended = false;
      const timer = setTimeout(() => {
        timedOut = true;
        ctl.abort();
      }, o.timeoutMs ?? 60_000);
      const onAbort = () => ctl.abort();
      o.signal?.addEventListener("abort", onAbort, { once: true });
      try {
        for await (const ev of v1.threads.stream({ path: { id } }, { signal: ctl.signal, ...(o.cursor ? { lastEventId: o.cursor } : {}) })) {
          const e = ev as ProtocolThreadEvent;
          if (e.type === "snapshot") {
            o.onSnapshot?.(e);
            continue;
          }
          yield e;
          if (e.type === "turn-end") {
            ended = true;
            return;
          }
        }
      } finally {
        clearTimeout(timer);
        o.signal?.removeEventListener("abort", onAbort);
      }
      if (timedOut) throw new Error(`watchTurn timed out after ${o.timeoutMs ?? 60_000}ms waiting for turn-end on ${id}`);
      if (!ended && !o.signal?.aborted) throw new Error(`watchTurn: the stream for ${id} ended without a turn-end`);
    },
    createThread: (wolf, body) => v1.threads.create({ body: { ...body, wolf } as never }),
    async listChildren(id, o = {}) {
      return (await v1.threads.children({ path: { id }, ...(o.all ? { query: { all: "1" as const } } : {}) } as never)).items;
    },
    async getLedger(id) {
      return (await v1.threads.ledger({ path: { id } })).entries;
    },
    cards: {
      answer: (id, callId, answers, tool) => v1.threads.answerCard({ path: { id, callId }, body: { answers, ...(tool ? { tool } : {}) } as never }),
      save: (id, callId, page, answers, o = {}) =>
        v1.threads.saveCardPage({
          path: { id, callId, page: String(page) },
          body: { answers, ...(o.goto !== undefined ? { goto: o.goto } : {}), ...(o.stepsKey ? { stepsKey: o.stepsKey } : {}) } as never,
        }),
      note: (id, callId, n) =>
        v1.threads.putCardNote({
          path: { id, callId },
          body: { ...(n.text ? { text: n.text } : {}), ...(n.attachments?.length ? { attachments: n.attachments } : {}) } as never,
        }),
      submit: (id, callId, body = {}) => v1.threads.submitCard({ path: { id, callId }, body: body as never }),
      // Empty text and empty attachments are left out, so "neither" reaches the server as `{}` and is refused there (400).
      bindText: (id, callId, qid, text, attachments, multi, stepsKey) =>
        v1.threads.bindCardText({
          path: { id, callId, qid },
          body: { ...(text ? { text } : {}), ...(attachments?.length ? { attachments } : {}), ...(multi ?? {}), ...(stepsKey ? { stepsKey } : {}) } as never,
        }),
      skip: (id, callId) => v1.threads.skipCard({ path: { id, callId } }),
    },
    uploadAttachment: (id, data, o) => v1.attachments.uploadToThread({ path: { id }, body: data, name: o.name ?? "", mime: o.mimeType }),
  };
}
