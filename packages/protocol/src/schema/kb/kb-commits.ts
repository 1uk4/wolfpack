/** Hub KB commit bodies (POST /v1/kb/commits). Only the curator (system, in-process) and the operator may commit. */
import { z } from "zod";
import { PageQuerySchema, pageSchema } from "../../v1/pagination.js";

/** Path of a committable file, relative to `kb/base/domains/<domain>/`. Nothing else is accepted. */
export const KB_COMMIT_PATH =
  /^(entries\/[A-Za-z0-9._~-]+\.md|versions\/(?!\.{1,2}\/)[A-Za-z0-9._~-]+\/[A-Za-z0-9._~-]+\.md|retired\/[A-Za-z0-9._~-]+\.md|_registry\.md|_digest\.json|INDEX\.md|RETIRED\.md)$/;
/** Reserved pseudo-domain for the hub's den-local KB files (they live in `<dataDir>`, not in a domain folder). Never synced to wolves. */
export const KB_DEN_DOMAIN = "_den";
/** Den-local committable files, relative to `<dataDir>`: the sections snapshot and the KB ledger. Only with domain `_den`. */
export const KB_LEDGER_PATH = "ledger/events.jsonl";
export const KB_DEN_PATH = /^(sections\/_sections\.json|ledger\/events\.jsonl)$/;
/** `sha256:<64 hex>` (contentHash of the file's UTF-8 text). */
export const KB_HASH = /^sha256:[0-9a-f]{64}$/;
/** Request body cap of the route, bytes (a batch carries whole files). */
export const KB_COMMIT_BODY_LIMIT = 8 * 1024 * 1024;

/** Domain and path belong together: den files only under `_den`, domain files never under it. Enforced here so every parser of a change gets it. */
const pathOk = (c: { domain: string; path: string }) => (c.domain === KB_DEN_DOMAIN ? KB_DEN_PATH.test(c.path) : KB_COMMIT_PATH.test(c.path));
const PATH_MSG =
  "path not allowed for this domain (entries/<id>.md, versions/<id>/<name>.md, retired/<id>.md, _registry.md, _digest.json, INDEX.md, RETIRED.md; only domain _den takes sections/_sections.json and ledger/events.jsonl)";
const utf8 = new TextEncoder();
const common = { domain: z.string().min(1), path: z.string() };
const hash = z.string().regex(KB_HASH);
/** Caps of one append op: lines, and total bytes (each line plus its newline). */
export const KB_APPEND_MAX_LINES = 500;
export const KB_APPEND_MAX_BYTES = 1024 * 1024;

/**
 * create: prevHash null (the file must not exist). update: prevHash = hash of the current file. delete: prevHash = hash of the
 * current file, contentHash null, no content. contentHash must equal sha256 of `content`.
 * append: only domain `_den`, path `ledger/events.jsonl` (the ledger is append-only: whole-file ops on it are rejected). Each
 * line is one JSON ledger event without a newline; they are added to the end of the ledger inside the batch. No prevHash.
 */
export const KbChangeSchema = z
  .discriminatedUnion("op", [
    z.object({ op: z.literal("create"), ...common, content: z.string(), contentHash: hash, prevHash: z.null() }).strict(),
    z.object({ op: z.literal("update"), ...common, content: z.string(), contentHash: hash, prevHash: hash }).strict(),
    z.object({ op: z.literal("delete"), ...common, contentHash: z.null(), prevHash: hash }).strict(),
    z
      .object({
        op: z.literal("append"),
        domain: z.literal(KB_DEN_DOMAIN),
        path: z.literal(KB_LEDGER_PATH),
        lines: z
          .array(
            z
              .string()
              .min(1)
              .regex(/^[^\r\n]*$/, "a line has no newline"),
          )
          .min(1)
          .max(KB_APPEND_MAX_LINES),
      })
      .strict()
      .refine((c) => c.lines.reduce((n, l) => n + utf8.encode(l).length + 1, 0) <= KB_APPEND_MAX_BYTES, "append is over the size cap"),
  ])
  .superRefine((c, ctx) => {
    if (c.op === "append") return;
    if (!pathOk(c)) ctx.addIssue({ code: "custom", path: ["path"], message: PATH_MSG });
    else if (c.path === KB_LEDGER_PATH) ctx.addIssue({ code: "custom", path: ["path"], message: "the ledger is append-only: use op append" });
  });
export type KbChange = z.infer<typeof KbChangeSchema>;

export const KbCommitRequestSchema = z
  .object({
    changes: z.array(KbChangeSchema).min(1).max(500),
    /** Batch id stamped on the entry_written / entry_retired events; the hub makes one per call when absent. */ runId: z.string().min(1).max(64).optional(),
  })
  .strict();
export type KbCommitRequest = z.infer<typeof KbCommitRequestSchema>;

export const KbCommitResponseSchema = z.object({
  committed: z.number().int(),
  /** Entry ids touched (entries/*.md changes), across domains. */
  entryIds: z.array(z.string()),
  domains: z.array(z.string()),
  files: z.array(z.object({ domain: z.string(), path: z.string(), op: z.enum(["create", "update", "delete", "append"]), contentHash: z.string().nullable() })),
});
export type KbCommitResponse = z.infer<typeof KbCommitResponseSchema>;

/** POST /v1/kb/sections/remove: drop one already-empty section from a running hub (operator only). */
export const KbSectionRemoveRequestSchema = z.object({ domain: z.string().min(1), sectionId: z.string().min(1), dryRun: z.boolean().optional() }).strict();
export type KbSectionRemoveRequest = z.infer<typeof KbSectionRemoveRequestSchema>;

export const KbSectionRemoveResponseSchema = z.object({
  /** `removed`, or `would_remove` on a dry run. */
  status: z.enum(["removed", "would_remove"]),
  /** The section and any parent section the removal left empty. */
  removed: z.array(z.string()),
});
export type KbSectionRemoveResponse = z.infer<typeof KbSectionRemoveResponseSchema>;

/**
 * GET /v1/kb/commits: the commits of the hub's KB, newest first (work-wolfpack-oaAwox1). One commit = one recorded batch of one
 * workspace (domain). `commit` is `<domain>:<first revision>`. `revisions` is the range the batch took in the domain's change log.
 * `actor`, `reason` and `action` come from the batch's `entry_managed` ledger line (owner management); absent otherwise.
 */
export const KbCommitRefSchema = z.strictObject({
  commit: z.string().min(1),
  domain: z.string().min(1),
  at: z.string().datetime({ offset: true }),
  message: z.string(),
  revisions: z.strictObject({ from: z.number().int().nonnegative(), to: z.number().int().nonnegative() }),
  files: z.array(z.strictObject({ path: z.string(), op: z.enum(["create", "update", "delete"]) })),
  action: z.enum(["retire", "move", "delete", "restore"]).optional(),
  actor: z.string().optional(),
  reason: z.string().optional(),
});
export type KbCommitRefV1 = z.infer<typeof KbCommitRefSchema>;
/** Query: the common page query plus an optional workspace filter. */
export const KbCommitListQuerySchema = PageQuerySchema.extend({ domain: z.string().min(1).optional() });
export const KbCommitListResponseSchema = pageSchema(KbCommitRefSchema);
