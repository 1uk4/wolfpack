/** Which thread views the host keeps mounted (hidden) so a revisit paints at once. Pure; the host holds the list. */

/** Views kept, the current one included. */
export const MAX_KEPT_THREADS = 3;
/** localStorage escape hatch: "1" keeps only the current view, as before. Read once when the host mounts: change it, then reload. */
export const KEEP_FLAG = "wp.threadKeep";

export function keepCap(storage?: { getItem(k: string): string | null } | null): number {
  try {
    const s = storage === undefined ? (typeof localStorage === "undefined" ? null : localStorage) : storage;
    return s?.getItem(KEEP_FLAG) === "1" ? 1 : MAX_KEPT_THREADS;
  } catch {
    return MAX_KEPT_THREADS;
  }
}

/** `id` first, the others in their order, at most `cap`. Same array when nothing changes. */
export function touchRecent(recent: readonly string[], id: string, cap: number): readonly string[] {
  if (recent[0] === id && recent.length <= cap) return recent;
  return [id, ...recent.filter((r) => r !== id)].slice(0, Math.max(1, cap));
}

/** Without `id`; the same array when it is not there. */
export const dropRecent = (recent: readonly string[], id: string): readonly string[] => (recent.includes(id) ? recent.filter((r) => r !== id) : recent);
