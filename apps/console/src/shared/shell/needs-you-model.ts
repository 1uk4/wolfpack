// The rules behind the shell's needs-you bell (F17-5). Pure: no React, no SDK.
import type { NeedsYouItem } from "@wolfpack/protocol";
import type { SystemId, SystemManifest } from "../manifest";

/** The badge text: nothing at 0, the number up to 9, then "9+". */
export function badgeText(n: number): string {
  if (n <= 0) return "";
  return n > 9 ? "9+" : String(n);
}

/** A system that is in the manifest list and not switched off on this device (a required system is never off). */
function enabled(systems: readonly Pick<SystemManifest, "id" | "required" | "links">[], hidden: readonly SystemId[], id: SystemId) {
  const s = systems.find((x) => x.id === id);
  return s && (s.required || !hidden.includes(id)) ? s : undefined;
}

/**
 * Where an item is answered. A card goes to its host thread (the parent thread for a sub-agent's card); an approval or conflict to the Work
 * approvals tab. The bell lives in the shell, so it works with any system off: Threads missing falls back to the plain `#/threads?id=` address
 * (the same one the Threads manifest builds), and Work off means no link (the row is still shown, and still answerable in place).
 */
export function itemHref(
  item: NeedsYouItem,
  systems: readonly Pick<SystemManifest, "id" | "required" | "links">[],
  hidden: readonly SystemId[],
): string | null {
  if (item.kind === "card") {
    const id = item.hostThreadId ?? item.threadId;
    if (!id) return null;
    const link = enabled(systems, hidden, "thread")?.links["item"] as ((id: string) => string) | undefined;
    return link ? link(id) : `#/threads?id=${encodeURIComponent(id)}`;
  }
  const approvals = enabled(systems, hidden, "work")?.links["approvals"] as (() => string) | undefined;
  return approvals ? approvals() : null;
}

/** "3 min ago" style age, coarse on purpose. */
export function ageText(raisedAt: string, now: number): string {
  const s = Math.max(0, Math.floor((now - Date.parse(raisedAt)) / 1000));
  if (!Number.isFinite(s)) return "";
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

/** Names one announcement of an item. A loop's key is its work item, so a later run that replaces the entry is told apart by its time. */
export const noticeKey = (i: Pick<NeedsYouItem, "key" | "kind" | "raisedAt">): string => (i.kind === "loop" ? `${i.key}@${i.raisedAt}` : i.key);

/**
 * Which items to announce with an OS notification. `prev` is the set of notice keys seen so far (null before the first snapshot: nothing
 * fires, the items count as seen). Each item is announced once; a key is forgotten when it leaves the list, except for the cards of a wolf
 * that did not answer (the other kinds come from the hub's own store). A wolf that did not answer the first snapshot has unknown cards, so its
 * first good answer is silent too (`unread:<wolf>` in the set). A tool request's card is not announced: its approval is.
 */
export function notifyFresh(
  prev: ReadonlySet<string> | null,
  snap: { items: readonly NeedsYouItem[]; stale: readonly string[] },
): { fresh: NeedsYouItem[]; seen: Set<string> } {
  const seen = new Set(snap.items.map(noticeKey));
  for (const k of prev ?? []) {
    const wolf = k.startsWith("card:") ? k.split(":")[1] : undefined;
    const unread = k.startsWith("unread:") ? k.slice("unread:".length) : undefined;
    if (snap.stale.includes(wolf ?? unread ?? "")) seen.add(k);
  }
  if (prev === null) return { fresh: [], seen: new Set([...seen, ...snap.stale.map((w) => `unread:${w}`)]) };
  const known = (i: NeedsYouItem) => prev.has(noticeKey(i)) || (i.kind === "card" && prev.has(`unread:${i.wolf}`));
  return { fresh: snap.items.filter((i) => i.card?.meta?.["row"] !== "tool-ask" && !known(i)), seen };
}
