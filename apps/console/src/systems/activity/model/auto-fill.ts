/** Hidden rows (owner actions, idle beats) can leave a page with a few visible rows: load on by itself, bounded per user action. */
export const MIN_VISIBLE_ROWS = 20;
export const MAX_AUTO_PAGES = 5;

export function wantAutoFill(s: { visible: number; nextCursor: string | undefined; loading: boolean; failed: boolean; extraPages: number }): boolean {
  return !!s.nextCursor && !s.loading && !s.failed && s.visible < MIN_VISIBLE_ROWS && s.extraPages < MAX_AUTO_PAGES;
}
