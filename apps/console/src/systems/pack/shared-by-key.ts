// What every mounted sidebar shares: one machine poll and one live-load watch per api.
export type RefreshState = { refresh: () => unknown; failed: number };

type Running<S> = WeakMap<object, { members: Set<S>; stop: () => void }>;
export const packPolls: Running<{ current: RefreshState }> = new WeakMap();
export const packWatches: Running<object> = new WeakMap();

/** Runs `start` once per `key` while any mounted caller holds it; the last release stops it. */
export function shareByKey<S>(running: Running<S>, key: object, member: S, start: (members: Set<S>) => () => void): () => void {
  let entry = running.get(key);
  if (!entry) {
    const members = new Set<S>([member]);
    entry = { members, stop: start(members) };
    running.set(key, entry);
  } else entry.members.add(member);
  const held = entry;
  return () => {
    held.members.delete(member);
    if (held.members.size > 0) return;
    running.delete(key);
    held.stop();
  };
}
