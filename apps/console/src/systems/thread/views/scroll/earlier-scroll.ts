// Loading earlier messages from the top of the transcript: when the trigger fires and where the scroll lands afterwards.
// The rules are pure; `useEarlierScroll` wires them to a scroll element.
import { useEffect, useLayoutEffect, useRef } from "react";

/** The list counts as "read from the bottom" within this many px of the end. */
export const NEAR_BOTTOM_PX = 48;
/** The top trigger fires within this many px of the top. */
export const TOP_TRIGGER_PX = 48;

/** The trigger arms once the list has been near the bottom, so a thread that opens short or mid-scroll never loads at once. */
export function armedAfter(armed: boolean, distanceFromBottom: number): boolean {
  return armed || distanceFromBottom <= NEAR_BOTTOM_PX;
}

export function shouldLoadEarlier(s: { armed: boolean; scrollTop: number; hasMore: boolean; loading: boolean }): boolean {
  return s.armed && s.hasMore && !s.loading && s.scrollTop <= TOP_TRIGGER_PX;
}

/** After older rows were added above, the scroll position that keeps the reader on the same line. */
export function restoredScrollTop(prevTop: number, prevHeight: number, nextHeight: number): number {
  return prevTop + (nextHeight - prevHeight);
}

export interface EarlierScrollOptions {
  hasMore: boolean;
  loading: boolean;
  /** Messages loaded before the newest page: a change means a page landed. */
  earlierCount: number;
  /** Loads a page; resolves to how many messages it added. */
  load(): Promise<number>;
}

/** Loads the next page when the reader reaches the top (after the arming rule), then restores the scroll position by the measured height delta. */
export function useEarlierScroll(el: HTMLElement | null, o: EarlierScrollOptions): void {
  const armed = useRef(false);
  const pending = useRef<{ top: number; height: number } | null>(null);
  const latest = useRef(o);
  latest.current = o;

  useEffect(() => {
    if (!el) return;
    const distance = () => el.scrollHeight - el.scrollTop - el.clientHeight;
    const onScroll = () => {
      armed.current = armedAfter(armed.current, distance());
      // One load at a time: a trigger while a page is on its way is ignored.
      if (pending.current) return;
      const cur = latest.current;
      if (!shouldLoadEarlier({ armed: armed.current, scrollTop: el.scrollTop, hasMore: cur.hasMore, loading: cur.loading })) return;
      pending.current = { top: el.scrollTop, height: el.scrollHeight };
      void cur.load().then((added) => {
        if (added === 0) pending.current = null;
      });
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    // The list opens pinned to the bottom, which may not emit a scroll event: arm from the laid-out position.
    const timer = setTimeout(() => {
      armed.current = armedAfter(armed.current, distance());
    });
    return () => {
      el.removeEventListener("scroll", onScroll);
      clearTimeout(timer);
    };
  }, [el]);

  useLayoutEffect(() => {
    const p = pending.current;
    if (!p || !el) return;
    pending.current = null;
    el.scrollTop = restoredScrollTop(p.top, p.height, el.scrollHeight);
  }, [o.earlierCount, el]);
}
