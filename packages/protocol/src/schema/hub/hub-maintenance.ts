/** Owner-only hub maintenance routes `POST /v1/hub/maintenance/<op>` (decision 0003): the live-hub forms of `kb-retire` and `rebuild`. */
import { z } from "zod";
import { KbManageResponseSchema } from "../kb/kb-manage.js";
import {
  RebuildApplyResponseSchema,
  RebuildFlagsSchema,
  RebuildListResponseSchema,
  RebuildPreviewResponseSchema,
  RebuildRestoreResponseSchema,
} from "../kb/kb-rebuild.js";

/** `wolfpack hub kb-retire`: entry ids; `dryRun` answers the preview and writes nothing; anchored entries need `force`. */
export const MaintenanceKbRetireBodySchema = z.strictObject({
  ids: z.array(z.string().min(1)).min(1).max(50),
  dryRun: z.boolean().optional(),
  force: z.boolean().optional(),
});
/** The preview (dry run) or the applied result of the owner retire route. */
export const MaintenanceKbRetireResponseSchema = KbManageResponseSchema;

/** `wolfpack hub rebuild <sub>`: `preview` needs `domain`, `apply` needs `plan`, `restore` needs `domain` and `stamp`. `wait` holds a preview open until its job ends. */
export const MaintenanceRebuildBodySchema = z
  .strictObject({
    sub: z.enum(["preview", "apply", "restore", "ls"]),
    domain: z.string().min(1).optional(),
    plan: z.string().min(1).optional(),
    stamp: z.string().min(1).optional(),
    flags: RebuildFlagsSchema.optional(),
    wait: z.boolean().optional(),
  })
  .refine((b) => b.sub !== "preview" || b.domain !== undefined, { message: "preview needs domain", path: ["domain"] })
  .refine((b) => b.sub !== "apply" || b.plan !== undefined, { message: "apply needs plan", path: ["plan"] })
  .refine((b) => b.sub !== "restore" || (b.domain !== undefined && b.stamp !== undefined), { message: "restore needs domain and stamp", path: ["stamp"] });
/** A preview waited for (`wait`) answers the finished job beside its id. */
export const MaintenanceRebuildWaitedSchema = RebuildPreviewResponseSchema.omit({ status: true }).extend({
  state: z.enum(["running", "done", "failed"]),
  planId: z.string().optional(),
  error: z.string().optional(),
});
export const MaintenanceRebuildResponseSchema = z.union([
  RebuildPreviewResponseSchema,
  MaintenanceRebuildWaitedSchema,
  RebuildApplyResponseSchema,
  RebuildRestoreResponseSchema,
  RebuildListResponseSchema,
]);
