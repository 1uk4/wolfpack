export const DAY_MS = 86_400_000;
export const WINDOW_DAYS = 30;
/** First day number (days since epoch) inside the 30-day read window ending at `now`. */
export const dayCutoff = (now: number): number => Math.floor(now / DAY_MS) - (WINDOW_DAYS - 1);
/** Day bucket key of a timestamp, as stored in the per-day reads map. */
export const dayKey = (ts: number): string => String(Math.floor(ts / DAY_MS));
