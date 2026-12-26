/** A feature filter runs on the client over history pages, so a scoped list auto-loads more pages while it has few matches. Bounded per user action. */
export const MIN_SCOPED_ROWS = 10;
export const MAX_EXTRA_PAGES = 5;

export function wantMorePages(s: { scoped: boolean; matches: number; nextCursor: string | undefined; extraPages: number }): boolean {
  return s.scoped && !!s.nextCursor && s.matches < MIN_SCOPED_ROWS && s.extraPages < MAX_EXTRA_PAGES;
}
