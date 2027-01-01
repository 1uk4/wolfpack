import type { NeedsYouItem } from "@wolfpack/protocol";

const CACHE = "wolfpack-push";
const RECORD = "/__push/shown";
const LOCK = "wolfpack.push.shown";

export interface Shown {
  tag: string;
  body: string;
}

export function reviewShown(i: { shown: readonly Shown[]; onScreen: readonly string[]; items: readonly NeedsYouItem[]; stale: readonly string[] }): {
  answered: string[];
  missed: Shown[];
} {
  // A wolf that did not answer has unknown cards, not answered ones.
  const waits = (tag: string) => i.items.some((x) => x.key === tag) || (tag.startsWith("card:") && i.stale.includes(tag.split(":")[1]!));
  const all = new Set([...i.onScreen.filter(Boolean), ...i.shown.map((s) => s.tag)]);
  return {
    answered: [...all].filter((t) => !waits(t)),
    missed: i.shown.filter((s) => !i.onScreen.includes(s.tag) && i.items.some((x) => x.key === s.tag)),
  };
}

export async function readShown(): Promise<Shown[]> {
  if (typeof caches === "undefined") return [];
  const hit = await (await caches.open(CACHE)).match(RECORD);
  return hit ? ((await hit.json()) as Shown[]) : [];
}

export async function forgetShown(tags: readonly string[]): Promise<void> {
  if (typeof caches === "undefined" || tags.length === 0) return;
  const forget = async () => {
    const left = (await readShown()).filter((s) => !tags.includes(s.tag));
    await (await caches.open(CACHE)).put(RECORD, new Response(JSON.stringify(left)));
  };
  // The service worker writes the same record, under the same lock.
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  await (locks ? locks.request(LOCK, forget) : forget());
}
