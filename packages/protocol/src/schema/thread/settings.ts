import { z } from "zod";

// ---- composer controls: per-thread settings ------------------------------------------------------------------------
/** The wolf's model tiers a thread can run on (the actual models come from the wolf's models.json). */
export const ThreadTierSchema = z.enum(["main", "smart", "fast"]);
export type ThreadTier = z.infer<typeof ThreadTierSchema>;
export const THREAD_TIERS = ThreadTierSchema.options;
/** The fixed thread palette (readable on the dark theme). Keys are what settings store; hex is for display.
 *  The `teal` key is stored in settings, so it stays; its colour is lime (#a3e635) because a teal thread colour was too
 *  close to the UI's teal accent (#2dd4bf). Show it as "lime" (THREAD_COLOR_NAMES in the console). */
export const THREAD_COLORS = {
  red: "#f07178",
  orange: "#f5a15a",
  yellow: "#e6cd69",
  green: "#8bd17c",
  teal: "#a3e635",
  blue: "#6cb2f2",
  purple: "#b69cf5",
  pink: "#f28cc4",
  // Added later (18 in all). Appended, never reordered: the first 8 keep their hexes.
  amber: "#fbbf24",
  emerald: "#34d399",
  cyan: "#22d3ee",
  sky: "#38bdf8",
  indigo: "#8b93f5",
  violet: "#c084fc",
  fuchsia: "#e879f9",
  rose: "#fb7185",
  slate: "#94a3b8",
  copper: "#d08a5c",
} as const;
export const THREAD_COLOR_KEYS = [
  "red",
  "orange",
  "yellow",
  "green",
  "teal",
  "blue",
  "purple",
  "pink",
  "amber",
  "emerald",
  "cyan",
  "sky",
  "indigo",
  "violet",
  "fuchsia",
  "rose",
  "slate",
  "copper",
] as const;
export const ThreadColorSchema = z.enum(THREAD_COLOR_KEYS);
export type ThreadColor = z.infer<typeof ThreadColorSchema>;
/** READ paths: a key this reader does not know (a newer palette) degrades to undefined (automatic) instead of failing the whole parse. Writes use the strict ThreadColorSchema. */
export const ThreadColorReadSchema = ThreadColorSchema.optional().catch(undefined);
export const THREAD_AUTONOMY_LEVELS = ["ask", "auto-ship", "hands-off"] as const;
export const ThreadAutonomySchema = z.enum(THREAD_AUTONOMY_LEVELS);
export type ThreadAutonomy = z.infer<typeof ThreadAutonomySchema>;
/** The old per-thread boolean read as a level: false = ask, true = auto-ship (never hands-off). */
export const autonomyOfLegacyAutoShip = (autoShip: unknown): ThreadAutonomy => (autoShip === true ? "auto-ship" : "ask");
/** Does task_done ship in a thread of this level without the owner card? */
export const shipsWithoutCard = (a: ThreadAutonomy): boolean => a !== "ask";
/** Per-thread composer settings. Persisted by the wolf; the defaults are `main` and auto-ship off. */
export const ThreadSettingsSchema = z.object({
  /** Owner's colour override (a palette key). Absent = automatic (derived from the thread id). */
  color: ThreadColorReadSchema,
  tier: ThreadTierSchema,
  /** Thread autonomy: "ask" raises a card per task ship; "auto-ship" ships tasks without a card and leaves PRs to the owner; "hands-off" also merges the thread's own PRs into its merge target on green CI. */
  autonomy: ThreadAutonomySchema.optional(),
  /** Legacy boolean, still sent beside `autonomy` (true for auto-ship and hands-off) so an older console keeps working. A payload with only this field reads through `autonomyOf`. */
  autoShip: z.boolean().optional(),
  /** true (also when absent): a console message sent while the wolf works steers the current turn. false: it queues (followUp) and runs after the turn. */
  steer: z.boolean().optional(),
});
/** The settings as they arrive on the wire: a payload from an older wolfd has `autoShip` only. */
export type ThreadSettingsWire = z.infer<typeof ThreadSettingsSchema>;
/** Settings with the level resolved. Use `resolveThreadSettings` to get one from a wire payload. */
export type ThreadSettings = Omit<ThreadSettingsWire, "autonomy"> & { autonomy: ThreadAutonomy };
/** The one place a level is read from a payload: `autonomy` when present, else the old boolean (true = auto-ship, otherwise ask). */
export const autonomyOf = (s: { autonomy?: ThreadAutonomy | undefined; autoShip?: boolean | undefined } | undefined): ThreadAutonomy =>
  s?.autonomy ?? autonomyOfLegacyAutoShip(s?.autoShip);
/** A wire payload with the level resolved and `autoShip` set to match (so what wolfd sends works for an older console too). */
export const resolveThreadSettings = (s: ThreadSettingsWire): ThreadSettings => {
  const autonomy = autonomyOf(s);
  return { ...s, autonomy, autoShip: shipsWithoutCard(autonomy) };
};
export const DEFAULT_THREAD_SETTINGS: ThreadSettings = { tier: "main", autonomy: "ask", autoShip: false, steer: true };
/** What GET/PUT settings answer: the settings plus the model each tier resolves to (a hint for the picker). */
export const ThreadSettingsResponseSchema = ThreadSettingsSchema.extend({
  models: z.object({ main: z.string().optional(), smart: z.string().optional(), fast: z.string().optional() }).optional(),
});
export type ThreadSettingsResponse = z.infer<typeof ThreadSettingsResponseSchema>;
/** PUT body: the fields to change (at least one). */
// ---- thread context stats + manual compaction ------------------------------------------------------------------------
/** GET /v1/threads/:id/context. Thresholds are absolute token counts; absent when the model's window is unknown. */
export const ThreadContextSchema = z.object({
  /** Current context size (last assistant usage plus an estimate of what came after). */
  tokens: z.number().int().nonnegative(),
  /** The model's context window. */
  window: z.number().int().positive().optional(),
  /** The background summary starts past this many tokens (wolf.yaml `compaction.startAt`, else pi-durable's default). */
  startAt: z.number().int().nonnegative().optional(),
  /** A generation waits for a compaction past this (window - reserveTokens). */
  waitAt: z.number().int().nonnegative().optional(),
  /** The `compaction.startAt` sizes that apply unclamped to this thread's model; when max is below min, none does. */
  minStartAt: z.number().int().nonnegative().optional(),
  maxStartAt: z.number().int().nonnegative().optional(),
  compactions: z.object({ count: z.number().int().nonnegative(), /** ISO time of the newest one. */ lastAt: z.string().optional() }),
  /** A compaction started by this wolf is in flight. */
  compacting: z.boolean(),
  /** The last manual compaction failed with this error (cleared when the next one starts). */
  compactError: z.string().optional(),
});
export type ThreadContext = z.infer<typeof ThreadContextSchema>;
export const CompactBodySchema = z.object({ instructions: z.string().max(4000).optional() });
export type CompactBody = z.infer<typeof CompactBodySchema>;
export const CompactAckSchema = z.object({ accepted: z.literal(true) });
export type CompactAck = z.infer<typeof CompactAckSchema>;
/** Clear the home thread's context down to `handoff`. The same `requestId` clears once. */
export const FreshStartBodySchema = z.object({ handoff: z.string().trim().min(1).max(50_000), requestId: z.string().min(1).max(200) });
export type FreshStartBody = z.infer<typeof FreshStartBodySchema>;
export const FreshStartAckSchema = z.object({ accepted: z.literal(true) });
/** Ask the wolf to write the handoff page. `pressId` names one press: it marks the page in the reply, and `fresh-<pressId>` is the requestId of Start. */
export const FreshStartPageBodySchema = z.object({ pressId: z.string().regex(/^[A-Za-z0-9-]{1,64}$/) });

/** Close / reopen a feature thread: its new state (closedReason set while closed). */
export const CloseThreadResponseSchema = z.object({ closed: z.boolean(), closedReason: z.string().optional() });
export type CloseThreadResponse = z.infer<typeof CloseThreadResponseSchema>;
export const RemoveThreadResponseSchema = z.object({ removed: z.literal(true) });
export type RemoveThreadResponse = z.infer<typeof RemoveThreadResponseSchema>;
/** POST /v1/threads/:id/archive: hides the thread from the default list; the transcript stays readable. Idempotent. */
export const ArchiveThreadResponseSchema = z.object({ archived: z.literal(true) });
export type ArchiveThreadResponse = z.infer<typeof ArchiveThreadResponseSchema>;
/** One thread type's share of the session store: conversations and the bytes of their entries. */
export const SessionSizeSchema = z.object({ threads: z.number().int().nonnegative(), bytes: z.number().int().nonnegative() });
/** GET /v1/wolves/:name/session-sizes: session size per thread type. There is no process bucket; nothing is deleted. */
export const SessionSizesSchema = z.object({ home: SessionSizeSchema, feature: SessionSizeSchema, subagent: SessionSizeSchema });
export type SessionSizes = z.infer<typeof SessionSizesSchema>;

/** `color: null` resets to automatic. */
export const ThreadSettingsPatchSchema = ThreadSettingsSchema.omit({ color: true })
  .partial()
  .extend({ color: ThreadColorSchema.nullable().optional() })
  .refine((p) => p.tier !== undefined || p.autonomy !== undefined || p.autoShip !== undefined || p.steer !== undefined || p.color !== undefined, {
    message: "tier, autonomy, autoShip or color is required",
  });
export type ThreadSettingsPatch = z.infer<typeof ThreadSettingsPatchSchema>;

/** `PATCH /v1/threads/:id`: settings plus close (`closed: true`) or reopen (`closed: false`); the rest is kept. */
export const ThreadPatchSchema = ThreadSettingsSchema.omit({ color: true })
  .partial()
  .extend({ color: ThreadColorSchema.nullable().optional(), closed: z.boolean().optional() })
  .refine(
    (p) =>
      p.tier !== undefined || p.autonomy !== undefined || p.autoShip !== undefined || p.steer !== undefined || p.color !== undefined || p.closed !== undefined,
    { message: "tier, autonomy, autoShip, color or closed is required" },
  );
export type ThreadPatch = z.infer<typeof ThreadPatchSchema>;
// ---- /composer controls ---------------------------------------------------------------------------------------------
