/**
 * What the hub sends this wolf about wolf messages (work-wolfpack-5lTvLWP): another wolf's message for the home thread, and the owner's
 * decision on one this wolf sent. The hub repeats a command whose answer it lost, so the handled ids are kept in `<den>/wolf-messages.json`.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { WolfMessageDecision } from "@wolfpack/protocol";
import { withWolfMessageMarker } from "../threads/thread-message-marker.js";

interface MessageDecided {
  id: string;
  decision: WolfMessageDecision;
  reason?: string;
}
type Status = { status: "accepted" | "already" };
/** Handled ids kept per list: far above what the hub can still resend. */
const KEPT_IDS = 1000;

export interface WolfInbox {
  /** Queue another wolf's message on the home thread: after the running turn, never steering it; behind an open card. */
  receive(m: { id: string; from: string; text: string }): Promise<Status>;
  decided(d: MessageDecided): Promise<Status>;
  /** Hook for the sending side (the message card is cleared here). Returns the unsubscribe. */
  onDecided(fn: (d: MessageDecided) => void): () => void;
}

export function createWolfInbox(d: { den: string | undefined; submitHome: (text: string) => Promise<unknown>; onError: (e: unknown) => void }): WolfInbox {
  const file = d.den ? join(d.den, "wolf-messages.json") : undefined;
  const read = (): { received: string[]; decided: string[] } => {
    try {
      const v = JSON.parse(readFileSync(file!, "utf8"));
      return { received: v.received ?? [], decided: v.decided ?? [] };
    } catch {
      return { received: [], decided: [] };
    }
  };
  const handled = read();
  const remember = (list: "received" | "decided", id: string): void => {
    handled[list] = [...handled[list], id].slice(-KEPT_IDS);
    if (!file) return;
    mkdirSync(d.den!, { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify(handled));
    renameSync(`${file}.tmp`, file);
  };
  const receiving = new Map<string, Promise<unknown>>();
  const listeners = new Set<(x: MessageDecided) => void>();

  return {
    async receive(m) {
      if (handled.received.includes(m.id)) return { status: "already" };
      const running = receiving.get(m.id);
      if (running) {
        await running;
        return { status: "already" };
      }
      // Remembered only once the thread took it: a failure (or a crash) leaves it for the hub to send again.
      const take = d.submitHome(withWolfMessageMarker(m.text, { from: m.from, id: m.id })).then(() => remember("received", m.id));
      receiving.set(m.id, take);
      try {
        await take;
      } finally {
        receiving.delete(m.id);
      }
      return { status: "accepted" };
    },
    async decided(x) {
      if (handled.decided.includes(x.id)) return { status: "already" };
      // Remembered (and acked) only once handled: after a crash or a throw the hub sends it again, so listeners take a repeat.
      for (const fn of listeners) fn(x);
      remember("decided", x.id);
      return { status: "accepted" };
    },
    onDecided(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
