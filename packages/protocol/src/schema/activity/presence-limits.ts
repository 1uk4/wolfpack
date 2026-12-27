/** Presence timings and caps (work-wolfpack-DIN2Jsr). Own file so inventory.ts and presence.ts can both use them without an import cycle. */
export const PRESENCE_WORKERD_REPORT_EVERY_MS = 30_000;
export const PRESENCE_CONSOLE_REPORT_EVERY_MS = 15_000;
/** A machine that has not reported within this is not online (its last report is kept, shown offline). */
export const PRESENCE_WORKERD_TTL_MS = 90_000;
export const PRESENCE_CONSOLE_TTL_MS = 45_000;
/** A machine not heard from for this long is dropped from the store (its last focus goes with it). */
export const PRESENCE_RETAIN_MS = 7 * 24 * 60 * 60 * 1000;
export const PRESENCE_MAX_CONSOLES = 64;
export const PRESENCE_MAX_WOLVES = 64;
export const PRESENCE_MAX_THREADS = 64;
export const PRESENCE_CONSOLE_BODY_MAX_BYTES = 4096;
