/**
 * Owner KB management (design 09 §11, work-wolfpack-O8OuSQ8): retire, move, delete (purge) and restore, each owner-only.
 *
 * Every mutating route takes a required non-empty `reason`. Without `confirm: true` it answers a PREVIEW and writes nothing: the files
 * that would change, the sections affected and the revision to restore from. With `confirm: true` it applies ONE writer-queue batch
 * (versions/ snapshot, the move or delete, the sections file, and a ledger event with actor, reason and the restorable revision).
 */
import { z } from "zod";

const Reason = z.string().trim().min(1).max(500);
const Id = z.string().regex(/^kb-[a-z0-9-]+-[0-9A-Za-z]{7}$/);
/** sec-<domain>-<6 alphanumerics>: no newline, colon or space can reach a frontmatter line. */
const SectionId = z.string().regex(/^sec-[a-z0-9]+-[0-9A-Za-z]{6}$/, "must be sec-<domain>-<6id>");
/** The hash each entry had in the preview (sha256 of the file the action reads). A confirm must send them back: a change since the preview is a 409 changed_since_preview. */
const Expect = z.record(z.string(), z.string().regex(/^sha256:[0-9a-f]{64}$/));
const head = { reason: Reason, confirm: z.boolean().optional(), expect: Expect.optional() };
const needsExpect = (b: { confirm?: boolean; expect?: Record<string, string> }, ids: string[]) =>
  b.confirm !== true || ids.every((i) => b.expect?.[i] !== undefined);
const EXPECT_MSG = "confirm needs expect: the hash of every entry from the preview";

export const KbRetireRequestSchema = z
  .strictObject({ ids: z.array(Id).min(1).max(50), force: z.boolean().optional(), ...head })
  .refine((b) => needsExpect(b, b.ids), EXPECT_MSG);
export const KbMoveRequestSchema = z
  .strictObject({ id: Id, toSection: SectionId.optional(), toDomain: z.string().min(1).optional(), ...head })
  .refine((b) => b.toSection !== undefined || b.toDomain !== undefined, "give toSection, toDomain or both")
  .refine((b) => needsExpect(b, [b.id]), EXPECT_MSG);
/** Hard delete of RETIRED entries only (the purge). A versions/ snapshot is kept, so it can be restored. */
export const KbDeleteRequestSchema = z.strictObject({ ids: z.array(Id).min(1).max(50), ...head }).refine((b) => needsExpect(b, b.ids), EXPECT_MSG);
/** `from`: `retired` (retired/<id>.md) or the name of a versions/<id>/<name>.md file, without `.md`. */
export const KbRestoreRequestSchema = z
  .strictObject({ id: Id, from: z.string().regex(/^[A-Za-z0-9._~-]+$/), ...head })
  .refine((b) => needsExpect(b, [b.id]), EXPECT_MSG);
export type KbRetireRequest = z.infer<typeof KbRetireRequestSchema>;
export type KbMoveRequest = z.infer<typeof KbMoveRequestSchema>;
export type KbDeleteRequest = z.infer<typeof KbDeleteRequestSchema>;
export type KbRestoreRequest = z.infer<typeof KbRestoreRequestSchema>;

export const KbManageResponseSchema = z.object({
  status: z.enum(["preview", "applied"]),
  action: z.enum(["retire", "move", "delete", "restore"]),
  reason: z.string(),
  /** Per entry: its domain, the id it ends with, and the revision (a versions/ file) that restores it. */
  entries: z.array(
    z.object({ id: z.string(), domain: z.string(), newId: z.string().optional(), restoreFrom: z.string().optional(), hash: z.string().optional() }),
  ),
  /** move to another workspace: live entries whose [[wikilinks]] name the old id and will break (links are not rewritten). */
  brokenLinks: z.array(z.string()).optional(),
  files: z.array(z.object({ domain: z.string(), path: z.string(), op: z.enum(["create", "update", "delete", "append"]) })),
  sections: z.array(z.string()),
  notes: z.array(z.string()),
});
export type KbManageResponse = z.infer<typeof KbManageResponseSchema>;

export const KbHistoryResponseSchema = z.object({
  id: z.string(),
  /** The ids this entry had before or after a cross-workspace move, itself included. */
  ids: z.array(z.string()).optional(),
  domain: z.string(),
  state: z.enum(["live", "retired", "gone"]),
  versions: z.array(z.object({ name: z.string(), size: z.number() })),
  events: z.array(
    z.object({
      at: z.string(),
      t: z.string(),
      entryId: z.string().optional(),
      actor: z.string().optional(),
      reason: z.string().optional(),
      action: z.string().optional(),
      revision: z.string().optional(),
    }),
  ),
});
export type KbHistoryResponse = z.infer<typeof KbHistoryResponseSchema>;

/** `details.kind` of a refused management call (409 `conflict`): the typed reasons. */
export const KB_MANAGE_REFUSALS = ["id_clash", "anchor_clash", "anchored", "not_retired", "not_live", "no_change", "changed_since_preview"] as const;
export type KbManageRefusal = (typeof KB_MANAGE_REFUSALS)[number];
