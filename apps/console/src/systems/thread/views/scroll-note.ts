/** Where a transcript was scrolled: the offset, and whether it sat at the bottom (so it follows new messages). */
export interface ScrollNote {
  top: number;
  bottom: boolean;
}

/** Within this many px of the bottom counts as at the bottom: use-stick-to-bottom's own STICK_TO_BOTTOM_OFFSET_PX, so a late 46px status row never turns a reader at the bottom into a scrolled-up one. */
const NEAR_BOTTOM_PX = 70;

/** A box with a height is measurable; a hidden (display:none) one reports 0 and must never overwrite a note. */
export function takeNote(prev: ScrollNote | null, m: { scrollTop: number; scrollHeight: number; clientHeight: number }, frozen: boolean): ScrollNote | null {
  if (frozen || m.clientHeight <= 0) return prev;
  return { top: m.scrollTop, bottom: m.scrollHeight - m.scrollTop - m.clientHeight < NEAR_BOTTOM_PX };
}

/** The offset to set synchronously on reveal: the true bottom (from the current layout) for a bottom note, else the saved offset. */
export function restoreTop(note: ScrollNote, m: { scrollHeight: number; clientHeight: number }): number {
  return note.bottom ? Math.max(0, m.scrollHeight - m.clientHeight) : note.top;
}
