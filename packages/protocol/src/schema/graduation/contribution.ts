/**
 * The typed contribution body: one strict schema for `POST /v1/contributions`, the SDK, the outbox `contribution` item and
 * `KbPort.submit` (08-memory.md §7; decision record 0081).
 *
 * The canonical shape is the live hub's contribution (`denTopicId`, `change`, `contentHash`, ...), plus a named `diff`.
 * Unknown fields are refused. An update needs `targets`, `baseHash` and `diff`. Transition window: an update that sends its diff
 * as `body` (the old form) is accepted and mapped to `diff`; the parsed value carries both, `body` equal to `diff`, which is
 * the form the hub stores and the intake reads.
 */
import { z } from "zod";

const ANCHOR_KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

const ContributionFields = {
  /** The submitting wolf. */
  from: z.string(),
  host: z.string().optional(),
  /** The wolf's local den topic id. */
  denTopicId: z.string(),
  change: z.enum(["create", "merge", "update"]),
  /** update only: hash of the full body the entry was last written from. */
  baseHash: z.string().optional(),
  /** update only: the entries the diff applies to, primary first. */
  targets: z.array(z.string().regex(/^kb-[A-Za-z0-9-]+$/)).optional(),
  /** update only: the proposed change, a unified diff from `baseHash`. */
  diff: z.string().optional(),
  contentHash: z.string(),
  prevHash: z.string().nullable(),
  domainHint: z.string(),
  summary: z.string(),
  session: z.string().optional(),
  /** "YYYY-MM-DD HH:MM". */
  submitted: z.string(),
  /** create and merge: the topic body. An update's legacy form carries its diff here. */
  body: z.string().optional(),
  sourceCreated: z.string().optional(),
  sourceUpdated: z.string().optional(),
  dateBasis: z.enum(["frontmatter", "git", "filename", "content", "mtime", "none"]).optional(),
  dateConfidence: z.enum(["high", "medium", "low", "none"]).optional(),
  currency: z.enum(["live", "snapshot", "archived"]).optional(),
  sourcePath: z.string().optional(),
  origin: z.enum(["wolf", "crawl"]).optional(),
  /** A placement hint; the KB decides the section. */
  anchor: z.string().optional(),
  verbatim: z.boolean().optional(),
  /** Sent by the file feeders (the kb parser sets it). The hub ignores it: it derives the submitter from the acting identity. */
  submitter: z.enum(["wolf", "operator"]).optional(),
  group: z.string().regex(ANCHOR_KEY).optional(),
  groupDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  /** A hint at the entry the contribution is about, never a bypass of the subject check. */
  target: z.string().optional(),
  source: z
    .object({
      feature: z.string().optional(),
      tasks: z.array(z.string()).optional(),
      recordLines: z.array(z.string()).optional(),
      recordLinesScope: z.literal("record").optional(),
    })
    .strict()
    .optional(),
};

/** The strict field set, before the change rules. */
export const ContributionInputSchema = z.object(ContributionFields).strict();

/** The parsed contribution: an update has `diff` and `body` (= `diff`); create and merge have `body`. */
export const ContributionBodySchema = ContributionInputSchema.superRefine((c, ctx) => {
  const need = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
  if (c.change === "update") {
    if (!c.targets?.length) need("targets", "an update needs targets");
    if (!c.baseHash) need("baseHash", "an update needs baseHash");
    if (c.diff === undefined && c.body === undefined) need("diff", "an update needs diff");
    else if (c.diff !== undefined && c.body !== undefined && c.diff !== c.body)
      need("body", "an update names its change in diff; leave body out (or equal to diff)");
  } else {
    if (c.body === undefined) need("body", `a ${c.change} needs body`);
    // An empty `targets` is the same as none: the file parser gives `targets: []` for a merge file.
    for (const k of ["diff", "baseHash", "targets"] as const)
      if (c[k] !== undefined && !(k === "targets" && c.targets?.length === 0)) need(k, `${k} is for an update only`);
  }
}).transform((c) => {
  // The change rules above guarantee the text; the fallback only satisfies the type.
  if (c.change !== "update") {
    const { targets: _empty, ...rest } = c;
    return { ...rest, ...(c.targets?.length ? { targets: c.targets } : {}), body: c.body ?? "" };
  }
  const diff = c.diff ?? c.body ?? ""; // legacy: the body is the diff
  return { ...c, diff, body: diff };
});

export type ContributionInput = z.input<typeof ContributionBodySchema>;
export type ContributionBody = z.output<typeof ContributionBodySchema>;

/**
 * What a caller hands the outbox, typed: the strict field set with completeness left to the hub (the item `body` stays `unknown` at runtime, so
 * a feed file or an incomplete write is queued, rejected by the hub with a typed `invalid_request`, dead-lettered and shown, not lost at enqueue).
 */
export const ContributionQueuedBodySchema = ContributionInputSchema.partial();
export type ContributionQueuedBody = z.input<typeof ContributionQueuedBodySchema>;

/** One entry per problem, each naming the field: `diff: an update needs diff`. Unknown fields are named by key. */
export function describeContributionIssues(error: z.ZodError): string {
  const lines: string[] = [];
  for (const i of error.issues) {
    if (i.code === "unrecognized_keys") for (const k of i.keys) lines.push(`${[...i.path, k].join(".")}: unknown field`);
    else lines.push(`${i.path.join(".") || "(body)"}: ${i.message}`);
  }
  return lines.join("; ");
}
