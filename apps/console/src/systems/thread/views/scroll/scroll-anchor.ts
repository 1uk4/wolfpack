/** Where a toggled block's header sat before the layout change: the view's scrollTop and the header's offset from the view's top. */
export interface HeaderAnchor {
  scrollTop: number;
  headerTop: number;
}

/**
 * The scrollTop that puts the header back at its old offset after the layout changed. `headerTopAfter` is its offset read at
 * `scrollTopNow`, the view's current scrollTop (it may have moved since the click, e.g. a smooth follow already under way).
 */
export function keepHeaderTop(before: HeaderAnchor, headerTopAfter: number, scrollTopNow: number = before.scrollTop): number {
  return scrollTopNow + (headerTopAfter - before.headerTop);
}

/** Follow new content to the bottom only if the reader was at the bottom before it arrived, and the growth is not the reader's own toggle. */
export function shouldFollow(s: { wasAtBottom: boolean; userToggle: boolean }): boolean {
  return s.wasAtBottom && !s.userToggle;
}
