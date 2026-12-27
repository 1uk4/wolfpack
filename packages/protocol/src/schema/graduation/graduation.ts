import { z } from "zod";
import { IsoSchema } from "../iso.js";
import { ErrorCodeSchema } from "../errors/errors.js";

// ------------------------------------------------------------ graduation

/** One KB entry a graduation will write (a distilled contribution), as previewed. */
export const GraduationContributionSchema = z.object({
  /** Den topic id it is emitted under. */
  id: z.string(),
  title: z.string(),
  summary: z.string(),
  /** Markdown. */
  body: z.string(),
  /** The initiative's own entry. */
  initiative: z.boolean(),
  /** The `- ` lines of its History section. */
  history: z.array(z.string()),
  /** The existing entry distill says this is about. */
  target: z.string().optional(),
  /** A standing feature's own pinned entry. */
  feature: z.boolean().optional(),
});
export type GraduationContribution = z.infer<typeof GraduationContributionSchema>;

/**
 * `POST /v1/wolves/:name/work/:id/graduate/preview`: what graduating the item would write to the KB. Nothing is sent
 * or archived. `token` identifies exactly this preview; confirm sends it back.
 */
/** The cap, in characters, of the owner-facing graduation summary (preview, approval request, audit line): one constant for all of them. */
export const GRADUATION_SUMMARY_MAX = 160;

/** One line, cut at a word boundary to at most `max` characters (a trailing "…" marks the cut). */
export function capSummary(text: string, max: number = GRADUATION_SUMMARY_MAX): string {
  const s = text.replace(/\s+/g, " ").trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  const sp = cut.lastIndexOf(" ");
  return `${(sp > max / 2 ? cut.slice(0, sp) : cut).trimEnd()}…`;
}

export const GraduationPreviewSchema = z.object({
  itemId: z.string(),
  kind: z.string(),
  title: z.string(),
  domain: z.string(),
  contributions: z.array(GraduationContributionSchema),
  /** 1-2 sentence summary of what graduating this item puts in the KB, at most GRADUATION_SUMMARY_MAX characters (absent on older previews). */
  summary: z.string().optional(),
  /** Pending observations folded into the Record just before the entries were distilled. */
  foldedObservations: z.number().int(),
  /** Non-blocking: totals not carried over, secrets redacted, a stale build, missing History lines. */
  warnings: z.array(z.string()),
  /** Set when the entries still break the knowledge lint: they cannot be sent. */
  blocked: z.string().optional(),
  /** Items a confirmed graduation archives (the item first, then what it contains). */
  archive: z.array(z.object({ id: z.string(), title: z.string() })),
  token: z.string(),
  createdAt: IsoSchema,
  /** A preview only exists for a ready item, so `ready` is true here; the field keeps the shape of the readiness check. */
  readiness: z.object({ ready: z.boolean(), reason: z.string().optional() }),
  /**
   * The item's Record before and after the duplicate-removal tidy (F9d). Optional: absent on previews from older hubs and wolves, and on previews of
   * an item with no Record. `after` equals `before` unless `status` is `tidied`; `reason` says why a tidy was not applied. Nothing is written until the owner confirms.
   */
  record: z
    .object({
      before: z.string(),
      after: z.string(),
      status: z.enum(["tidied", "unchanged", "skipped", "already"]),
      reason: z.string().optional(),
    })
    .optional(),
  /** What the preview's model calls (tidy and distill) cost, against the per-graduation cap: shown before the owner confirms. */
  cost: z
    .object({
      tidyUsd: z.number(),
      totalUsd: z.number(),
      capUsd: z.number(),
      /** Input plus output tokens the tidy and the whole preview used (cache tokens not counted). Absent on older previews. */
      tokens: z.object({ tidy: z.number().int().nonnegative(), total: z.number().int().nonnegative() }).optional(),
    })
    .optional(),
});
export type GraduationPreview = z.infer<typeof GraduationPreviewSchema>;

export const GraduationConfirmBodySchema = z.object({ token: z.string().min(1) });
export type GraduationConfirmBody = z.infer<typeof GraduationConfirmBodySchema>;

/**
 * `POST /v1/wolves/:name/work/:id/graduate/confirm` (job result): the wolf filed a graduate approval request on the hub
 * (`requestId`, `status` filed or pending, `graduated` false; nothing is sent until the owner approves). Older wolves that
 * graduated directly answer `graduated: true` without them.
 */
export const GraduationResultSchema = z.object({
  graduated: z.boolean(),
  /** The approval request filed on the hub. */
  requestId: z.string().optional(),
  status: z.enum(["filed", "pending"]).optional(),
  /** Den topic ids written to the KB inbox. */
  entries: z.array(z.string()),
  /** Work items archived (the item and what it contained). */
  archived: z.array(z.string()),
  /** Observations that arrived after the preview, folded in and included. */
  lateFolded: z.number().int(),
  /** Conversations on this wolf that were bound to the item or its tasks and are unbound now. */
  unbound: z.number().int(),
  /** Feature threads closed to read-only history. */
  closedThreads: z.array(z.string()),
  /** Non-blocking things that went wrong after the graduation happened (e.g. a feature thread that could not be closed). */
  warnings: z.array(z.string()).optional(),
});
export type GraduationResult = z.infer<typeof GraduationResultSchema>;

/**
 * `POST .../graduate/preview` and `POST .../graduate/confirm` start a background job on the wolf and answer at once with
 * it. A start while a job for the same item is running returns that running job instead of refusing. Poll
 * `GET .../graduate/status` for the outcome.
 */
/** `POST /v1/work/:id/graduation/preview` (hub, F7-9): 202 with the job id; poll `GET /v1/work/:id/graduation`. */
export const GraduationStartSchema = z.object({ jobId: z.string().min(1) });
export type GraduationStart = z.infer<typeof GraduationStartSchema>;
/** `POST /v1/work/:id/graduation/preview` body: `flush: true` asks the assignee's machine to push its observation pool first (30 s at most). */
export const GraduationPreviewBodySchema = z.object({ flush: z.boolean().optional() });
export type GraduationPreviewBody = z.infer<typeof GraduationPreviewBodySchema>;

export const GraduationJobKindSchema = z.enum(["preview", "confirm"]);
export type GraduationJobKind = z.infer<typeof GraduationJobKindSchema>;

export const GraduationJobSchema = z.object({
  jobId: z.string().min(1),
  kind: GraduationJobKindSchema,
  state: z.literal("running"),
  startedAt: IsoSchema,
});
export type GraduationJob = z.infer<typeof GraduationJobSchema>;

/**
 * `GET .../graduate/status`: where the item's graduation stands on this wolf.
 * - `none`: no job and no stored preview.
 * - `running`: a preview or confirm job is running.
 * - `preview_ready`: the preview finished (or was recovered from its token file after a restart); `preview.token` confirms it.
 * - `graduated`: the confirm finished (the result of the graduation).
 * - `error`: the last job failed; `code` is the error code the synchronous route would have answered (`not_ready`,
 *   `preview_stale`, `engine_error`, `memory_unavailable`). Nothing was archived.
 */
export const GraduationStatusSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("none") }),
  GraduationJobSchema,
  z.object({
    state: z.literal("preview_ready"),
    jobId: z.string().optional(),
    preview: GraduationPreviewSchema,
    /** Hub-run previews (F7-9): the stored preview stops being confirmable at this time. */
    expiresAt: IsoSchema.optional(),
    /** Non-blocking things the job noted (the assignee's machine could not say whether its thread is busy; pending observations stayed on an offline wolf). */
    warnings: z.array(z.string()).optional(),
    /** Set when this is the fallback after a failed confirm: the preview is still valid, but the send failed and must not look like a fresh preview. */
    lastError: z.object({ kind: GraduationJobKindSchema, code: ErrorCodeSchema, message: z.string() }).optional(),
  }),
  z.object({ state: z.literal("graduated"), jobId: z.string(), result: GraduationResultSchema }),
  z.object({ state: z.literal("error"), jobId: z.string(), kind: GraduationJobKindSchema, code: ErrorCodeSchema, message: z.string() }),
]);
export type GraduationStatus = z.infer<typeof GraduationStatusSchema>;

/**
 * `GET .../graduate/observations`: the pending observations in this wolf's pool that a graduation of the item would fold
 * (those tagged with the item or any of its descendant tasks), per work item.
 */
export const GraduationObservationsSchema = z.object({
  total: z.number().int(),
  byWork: z.array(z.object({ id: z.string(), title: z.string().optional(), count: z.number().int() })),
});
export type GraduationObservations = z.infer<typeof GraduationObservationsSchema>;
