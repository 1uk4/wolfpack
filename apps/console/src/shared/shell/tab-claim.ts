/** The part of Web Locks `claimOnce` needs (navigator.locks satisfies it). */
export interface TabLocks {
  request(name: string, options: { ifAvailable: true }, callback: (lock: object | null) => Promise<void>): Promise<unknown>;
}

/**
 * One notification per event across browser tabs: the tab that wins a Web Lock named after the event's key delivers,
 * and keeps the lock for the page's life so a tab judging later finds it taken. No Web Locks, or a failing one: deliver.
 */
export async function claimOnce(locks: TabLocks | undefined, key: string, deliver: () => void): Promise<void> {
  if (!locks) return deliver();
  let decided = false;
  let decide: () => void = () => {};
  const settled = new Promise<void>((resolve) => (decide = resolve));
  try {
    const requested = locks.request(`wolfpack-notify:${key}`, { ifAvailable: true }, async (lock) => {
      decided = true;
      decide();
      if (!lock) return;
      deliver();
      await new Promise<void>(() => {});
    });
    requested.catch(() => {});
    await Promise.race([settled, requested]);
  } catch {
    if (!decided) deliver();
  }
}
