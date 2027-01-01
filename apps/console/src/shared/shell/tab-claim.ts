export interface TabLocks {
  request(name: string, options: { ifAvailable?: true; mode?: "shared" }, callback: (lock: object | null) => Promise<void>): Promise<unknown>;
  query?(): Promise<{ held?: Array<{ name?: string }> }>;
}

const WATCHING = "wolfpack-watching";

export const isWatched = (): boolean => document.visibilityState === "visible" && document.hasFocus();

/** A shared lock held while this tab is watched; `sync` matches it to the tab and resolves once a dropped lock is free. */
export function watchingLock(locks: TabLocks | undefined): { sync(): Promise<unknown>; drop(): void } {
  let end: (() => void) | null = null;
  let done: Promise<unknown> = Promise.resolve();
  const drop = () => {
    end?.();
    end = null;
  };
  const sync = () => {
    if (!isWatched()) drop();
    else if (!end && locks) {
      const until = new Promise<void>((resolve) => (end = resolve));
      done = locks.request(WATCHING, { mode: "shared" }, () => until).catch(() => {});
    }
    return end ? Promise.resolve() : done;
  };
  return { sync, drop };
}

/** Whether some tab holds the watching lock. Unknown (no Web Locks, no query, a failing one) counts as no. */
export async function watchedByATab(locks: TabLocks | undefined): Promise<boolean> {
  try {
    const state = await locks?.query?.();
    return state?.held?.some((lock) => lock.name === WATCHING) ?? false;
  } catch {
    return false;
  }
}

/** One notification per event across tabs: the winner of a Web Lock named after `key` delivers and keeps it for the page's life. No Web Locks, or a failing one: deliver. */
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
