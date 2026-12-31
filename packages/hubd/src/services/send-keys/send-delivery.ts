/**
 * Hands a send key's message to the wolf's machine as `wolf.send` (work-wolfpack-ojSjYN3). Each message is stored first and leaves the
 * outbox only on an answer from the wolf, so whatever cannot be delivered waits up to 24 hours and is retried under the same requestId,
 * one at a time and in order per wolf. A message already handed to a machine cannot be recalled by switching its key off.
 */
import { WolfSendResultSchema, type CommandResponse, type SendResponse, type WolfSendArgs, type WolfSendResult } from "@wolfpack/protocol";
import type { SendOutbox, WaitingMessage } from "./send-outbox.js";

export const SEND_KEEP_MS = 24 * 60 * 60_000;
export const MAX_WAITING_PER_KEY = 20;
export const SEND_RETRY_MS = 30_000;

const WAITING: SendResponse = { accepted: true, waiting: true };
const DROPPED: SendResponse = { accepted: false, waiting: false };

type Why = "online" | "tick" | "other";

export interface SendDeliveryDeps {
  outbox: SendOutbox;
  hostOf: (wolf: string) => string | undefined;
  run: (host: string, req: { kind: "wolf.send"; args: WolfSendArgs }) => Promise<{ status: number; body: CommandResponse }>;
  keyIsOn: (keyId: string) => boolean;
  now: () => number;
  retryMs?: number;
}

export function createSendDelivery(d: SendDeliveryDeps) {
  const retryMs = d.retryMs ?? SEND_RETRY_MS;
  const answers = new Map<string, { promise: Promise<SendResponse>; resolve: (r: SendResponse) => void }>();
  const stalled = new Map<string, number>();
  const draining = new Set<string>();
  const again = new Set<string>();
  let closed = false;

  const answer = (requestId: string, r: SendResponse): void => {
    answers.get(requestId)?.resolve(r);
    answers.delete(requestId);
  };

  function prune(): void {
    for (const m of d.outbox.list())
      if (d.now() - m.receivedAt >= SEND_KEEP_MS || !d.keyIsOn(m.keyId)) {
        d.outbox.remove(m.requestId);
        answer(m.requestId, DROPPED);
      }
  }
  const oldest = (wolf: string): WaitingMessage | undefined => d.outbox.list().find((m) => m.wolf === wolf);

  async function attempt({ wolf, requestId, text }: WaitingMessage): Promise<WolfSendResult["outcome"]> {
    const host = d.hostOf(wolf);
    if (host === undefined) return "unavailable";
    try {
      const { body } = await d.run(host, { kind: "wolf.send", args: { wolf, requestId, text } });
      // Every other failure, a timeout included, may pass: the wolf drops a repeat of one requestId.
      if (!body.ok) return body.code === "not_sent_unsupported" ? "unsupported" : "unavailable";
      const r = WolfSendResultSchema.safeParse(body.data);
      return r.success ? r.data.outcome : "unavailable";
    } catch {
      return "unavailable";
    }
  }

  async function drain(wolf: string, why: Why): Promise<void> {
    if (draining.has(wolf)) {
      // A connect during an attempt is worth one more try; the timer must not be, or a slow failure would never be answered.
      if (why === "online") again.add(wolf);
      return;
    }
    const failedAt = stalled.get(wolf);
    if (why === "other" && failedAt !== undefined && d.now() - failedAt < retryMs) return;
    draining.add(wolf);
    try {
      for (;;) {
        prune();
        const head = closed ? undefined : oldest(wolf);
        if (!head) break;
        again.delete(wolf);
        const outcome = await attempt(head);
        if (closed) break;
        if (outcome === "unavailable") {
          if (again.has(wolf)) continue; // the machine came back while we waited
          stalled.set(wolf, d.now());
          for (const m of d.outbox.list()) if (m.wolf === wolf) answer(m.requestId, WAITING);
          break;
        }
        stalled.delete(wolf);
        d.outbox.remove(head.requestId);
        answer(head.requestId, { accepted: outcome === "accepted", waiting: false });
      }
    } finally {
      draining.delete(wolf);
      again.delete(wolf);
    }
  }
  const kickWolf = (wolf: string, why: Why = "other"): void =>
    void drain(wolf, why).catch((e) => console.error(`hubd: delivering sent messages failed (${(e as NodeJS.ErrnoException).code ?? "error"})`));
  const waitingWolves = (): string[] => [...new Set(d.outbox.list().map((m) => m.wolf))];

  prune(); // what expired while the hub was off
  const timer = setInterval(() => {
    prune();
    for (const wolf of waitingWolves()) kickWolf(wolf, "tick");
  }, retryMs);
  timer.unref();

  return {
    prune,
    waiting(keyId: string): number {
      prune();
      return d.outbox.list().filter((m) => m.keyId === keyId).length;
    },
    kick(host: string, online = false): void {
      for (const wolf of waitingWolves()) if (d.hostOf(wolf) === host) kickWolf(wolf, online ? "online" : "other");
    },
    async submit(keyId: string, { wolf, requestId, text }: WolfSendArgs): Promise<SendResponse> {
      prune();
      if (d.outbox.get(requestId)) return answers.get(requestId)?.promise ?? WAITING;
      if (d.outbox.list().filter((m) => m.keyId === keyId).length >= MAX_WAITING_PER_KEY) return DROPPED;
      if (!oldest(wolf)) stalled.delete(wolf);
      d.outbox.add({ requestId, keyId, wolf, text, receivedAt: d.now() });
      if (stalled.has(wolf)) {
        kickWolf(wolf);
        return WAITING;
      }
      let resolve!: (r: SendResponse) => void;
      const promise = new Promise<SendResponse>((r) => (resolve = r));
      answers.set(requestId, { promise, resolve });
      kickWolf(wolf);
      return promise;
    },
    stop(): void {
      closed = true;
      clearInterval(timer);
      for (const requestId of [...answers.keys()]) answer(requestId, WAITING);
    },
  };
}
export type SendDelivery = ReturnType<typeof createSendDelivery>;
