/**
 * The workspace shape on the wire (design 01, 05 §5). Strict: no paths, branch names or content, extra keys refused.
 * Vocabulary and the semantic checks (unit kind, done and closed stages) live in @wolfpack/work; this is the wire schema.
 */
import { ADAPTER_KINDS, CAPABILITIES, GATE_VALUES, PHASES, ROLES, SHAPE_VERSION, WOLF_ROLES, validateShape, type WorkspaceShape } from "@wolfpack/work";
import { z } from "zod";

const Name = z.string().min(1).max(64);

export const KindDefSchema = z
  .object({
    name: Name,
    role: z.enum(ROLES),
    parents: z.array(Name).default([]),
    needsCriteria: z.boolean().default(false),
    stages: z.array(Name).optional(),
  })
  .strict();

export const StageDefSchema = z.object({ name: Name, phase: z.enum(PHASES) }).strict();

export const GatesSchema = z.object({ graduate: z.enum(GATE_VALUES), archive: z.enum(GATE_VALUES), reassign: z.enum(GATE_VALUES) }).strict();

export const CapabilitiesSchema = z.object(Object.fromEntries(CAPABILITIES.map((c) => [c, z.boolean()])) as Record<(typeof CAPABILITIES)[number], z.ZodBoolean>).strict();

const Limit = z.number().int().min(1);
const LimitsSchema = z.object({ lineMax: Limit.optional(), linesPerCall: Limit.optional(), totalMax: Limit.optional() }).strict();
/** Record caps (02 section 3): workspace-wide limits plus a per-kind override. Set by workspace.yaml and by PATCH settings. */
export const RecordSettingsSchema = LimitsSchema.extend({ kinds: z.record(Name, LimitsSchema).optional() }).strict();

const AdapterShapeSchema = z.object({ kind: z.enum(ADAPTER_KINDS), capabilities: CapabilitiesSchema }).strict();
const PlacementSchema = z.object({ maxDeliverableDepth: z.number().int().min(1).max(10) }).strict();

const shapeFields = {
  version: z.literal(SHAPE_VERSION),
  kinds: z.array(KindDefSchema).min(1),
  stages: z.array(StageDefSchema).min(1),
  placement: PlacementSchema,
  gates: GatesSchema,
  record: RecordSettingsSchema.optional(),
  adapter: AdapterShapeSchema,
};

function semantic(s: WorkspaceShape, ctx: z.RefinementCtx): void {
  for (const i of validateShape(s)) ctx.addIssue({ code: "custom", message: i.message, params: { shapeError: i.code } });
}

/** The shape the hub holds and serves: carries the hub-owned revision and the derived roles map (wolf -> role). */
export const WorkspaceShapeSchema = z
  .object({ ...shapeFields, revision: z.number().int().nonnegative(), roles: z.record(Name, z.enum(WOLF_ROLES)).default({}) })
  .strict()
  .superRefine((s, ctx) => semantic(s as WorkspaceShape, ctx));

/** What `workspace push` sends: the shape from the file plus the revision it was based on. No roles (derived by the hub). */
export const WorkspaceShapePushSchema = z
  .object({ ...shapeFields, basedOnRevision: z.number().int().nonnegative() })
  .strict()
  .superRefine((s, ctx) => semantic({ ...s, revision: s.basedOnRevision, roles: {} }, ctx));

/** A workspace in a list: its registry settings and the shape revision (null when no shape is stored yet). */
export const WorkspaceSummarySchema = z
  .object({
    id: Name,
    name: Name,
    label: z.string().optional(),
    description: z.string().optional(),
    color: z.string().optional(),
    created: z.string().optional(),
    revision: z.number().int().nonnegative().nullable(),
  })
  .strict();

/** One workspace: the summary plus the full shape (null when none is stored). */
export const WorkspaceViewSchema = WorkspaceSummarySchema.extend({ shape: WorkspaceShapeSchema.nullable() }).strict();

/** `POST /v1/workspaces`: the registry entry; the shape starts as the default shape. */
export const WorkspaceCreateBodySchema = z
  .object({ name: Name, label: z.string().optional(), description: z.string().optional(), color: z.string().optional() })
  .strict();

/** `PATCH /v1/workspaces/:id`: registry settings and the hub-owned gates. Owner only. There is no `roles` here: roles are derived from pack.yaml (decision 0027). */
export const WorkspaceSettingsSchema = z
  .object({
    label: z.string().optional(),
    description: z.string().optional(),
    color: z.string().optional(),
    gates: GatesSchema.optional(),
    record: RecordSettingsSchema.optional(),
  })
  .strict();
export const WorkspaceUpdateBodySchema = z.object({ settings: WorkspaceSettingsSchema }).strict();

/** `PUT /v1/workspaces/:id/shape`: a push from `workspace.yaml`. */
export const WorkspaceShapePutBodySchema = z.object({ shape: WorkspaceShapePushSchema }).strict();
/** The stored shape after a push; `revision` repeats `shape.revision`. */
export const WorkspaceShapePutResponseSchema = z.object({ revision: z.number().int().nonnegative(), shape: WorkspaceShapeSchema }).strict();
export const WorkspaceDeleteResponseSchema = z.object({ deleted: Name }).strict();

export type WorkspaceSummary = z.infer<typeof WorkspaceSummarySchema>;
export type WorkspaceView = z.infer<typeof WorkspaceViewSchema>;
export type WorkspaceCreateBody = z.infer<typeof WorkspaceCreateBodySchema>;
export type WorkspaceUpdateBody = z.infer<typeof WorkspaceUpdateBodySchema>;
export type WorkspaceShapePutBody = z.infer<typeof WorkspaceShapePutBodySchema>;
export type WorkspaceShapePutResponse = z.infer<typeof WorkspaceShapePutResponseSchema>;

export type WorkspaceShapeWire = z.infer<typeof WorkspaceShapeSchema>;
export type WorkspaceShapePush = z.infer<typeof WorkspaceShapePushSchema>;

// Re-exported so consumers that depend on the protocol (hubd, the SDK) need no second dependency.
export {
  DEFAULT_WORKSPACE_SHAPE,
  ROLE_PERMISSIONS,
  WOLF_ROLES,
  readableWorkspaces,
  startPlan,
  roleCan,
  wolfWorkspaceAccess,
  workspaceRolesOf,
  type WolfRole,
  type WorkspacePermission,
  ShapeError,
  StaleRevisionError,
  assertValidShape,
  mergeShapePush,
  validateShape,
  recordLimits,
  LOG_FULL,
  RECORD_DEFAULTS,
  type RecordLimits,
  type RecordSettings,
  type PushedShape,
  type ShapeIssue,
  type WorkspaceShape,
} from "@wolfpack/work";
