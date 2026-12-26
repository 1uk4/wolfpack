/**
 * Dev-only aid for checking the docked composer: localStorage "wolfpack.dev.askDemo" = 1 adds a sample questionnaire (a free-text question and one with an Other box)
 * to the attached thread, at the source the ask sheet reads its cards from. Saves, notes and binds for it never reach the hub; Submit waits 1.5 s (the loader
 * shows) and then clears the card. Inert in production builds.
 */
import { useSyncExternalStore } from "react";
import type { PendingCard } from "@wolfpack/protocol";

export const DEMO_CALL_ID = "demo-ask";
export const DEMO_SUBMIT_MS = 1500;
const cache = new Map<string, PendingCard[]>();
let cleared = false;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

/** The demo card was submitted: it leaves. */
export function clearAskDemo(): void {
  cleared = true;
  emit();
}
/** Test reset (and a fresh page load starts uncleared anyway). */
export function resetAskDemo(): void {
  cleared = false;
  cache.clear();
  emit();
}
/** A stand-in for a hub mutation of the demo card: saves resolve at once, Submit after DEMO_SUBMIT_MS and then the card is cleared. */
export async function demoRun(submit: boolean): Promise<{ ok: true; data: unknown }> {
  if (submit) {
    await new Promise((r) => setTimeout(r, DEMO_SUBMIT_MS));
    clearAskDemo();
  }
  return { ok: true, data: {} };
}
/** The demo card as a snapshot-stable list (same array until it changes). */
export function useAskDemo(threadId: string): PendingCard[] {
  useSyncExternalStore(
    (fn) => {
      subs.add(fn);
      return () => void subs.delete(fn);
    },
    () => askDemoPending(threadId),
    () => EMPTY,
  );
  return askDemoPending(threadId);
}
const EMPTY: PendingCard[] = [];

export function askDemoPending(threadId: string): PendingCard[] {
  if (process.env.NODE_ENV === "production" || cleared) return EMPTY;
  try {
    if (globalThis.localStorage?.getItem("wolfpack.dev.askDemo") !== "1") return EMPTY;
  } catch {
    return EMPTY;
  }
  let hit = cache.get(threadId);
  if (!hit) {
    hit = [
      {
        callId: "demo-ask",
        threadId,
        raisedAt: "2026-12-11T09:00:00.000Z",
        card: {
          tool: "ask",
          paged: true,
          title: "Sample questions",
          fields: [
            { id: "name", kind: "free-text", label: "What should we call the release?", optional: true },
            {
              id: "env",
              kind: "single",
              label: "Where should it ship first?",
              optional: true,
              options: [
                { value: "stage", label: "Staging" },
                { value: "prod", label: "Production" },
              ],
            },
          ],
          steps: [{ fields: ["name", "env"] }],
        },
      } as unknown as PendingCard,
    ];
    cache.set(threadId, hit);
  }
  return hit;
}
