// What else to forget when the data layer drops its cache (an unpair, another pairing): state a system keeps outside the query client.
const dropped = new Set<() => void>();

export function onCacheDrop(fn: () => void): void {
  dropped.add(fn);
}
export function cacheDropped(): void {
  for (const fn of dropped) fn();
}
