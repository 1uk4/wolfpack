/** Where a toggled block's header sat before the layout change: the view's scrollTop and the header's offset from the view's top. */
export interface HeaderAnchor {
  scrollTop: number;
  headerTop: number;
}

/** The scrollTop that puts the header back at its old offset after the layout changed (its offset is now `headerTopAfter`). */
export function keepHeaderTop(before: HeaderAnchor, headerTopAfter: number): number {
  return before.scrollTop + (headerTopAfter - before.headerTop);
}

/** Follow new content to the bottom only if the reader was at the bottom before it arrived, and the growth is not the reader's own toggle. */
export function shouldFollow(s: { wasAtBottom: boolean; userToggle: boolean }): boolean {
  return s.wasAtBottom && !s.userToggle;
}
