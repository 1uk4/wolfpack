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

export const CapabilitiesSchema = z
  .object(Object.fromEntries(CAPABILITIES.map((c) => [c, z.boolean()])) as Record<(typeof CAPABILITIES)[number], z.ZodBoolean>)
  .strict();

const Limit = z.number().int().min(1);
const LimitsSchema = z.object({ lineMax: Limit.optional(), linesPerCall: Limit.optional(), totalMax: Limit.optional() }).strict();
/** Record caps (02 section 3): workspace-wide limits plus a per-kind override. Set by workspace.yaml and by PATCH settings. */
export const RecordSettingsSchema = LimitsSchema.extend({ kinds: z.record(Name, LimitsSchema).optional() }).strict();

export const InstructionsSourceSchema = z.enum(["hub", "repo"]);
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
  .object({
    ...shapeFields,
    instructionsSource: InstructionsSourceSchema.optional(),
    revision: z.number().int().nonnegative(),
    roles: z.record(Name, z.enum(WOLF_ROLES)).default({}),
  })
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
    /** Effective instructions source (0119); absent when no shape is stored. */
    instructionsSource: InstructionsSourceSchema.optional(),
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
    instructionsSource: InstructionsSourceSchema.optional(),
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

// Workspace instructions and standards (decision 0119): hub-held, revisioned markdown documents.
export const INSTRUCTIONS_MAX_BYTES = 65536;
export const INSTRUCTIONS_MAX_REVISIONS = 20;
/** `instructions` or a standard name (lower-case only). */
export const InstructionsNameSchema = z.union([
  z.literal("instructions"),
  z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9][a-z0-9_-]*$/),
]);
const Rev = z.number().int().nonnegative();
export const WorkspaceDocMetaSchema = z
  .object({ name: InstructionsNameSchema, revision: Rev, updatedAt: z.string(), updatedBy: z.string(), deleted: z.boolean(), bytes: Rev })
  .strict();
export const WorkspaceDocSchema = WorkspaceDocMetaSchema.extend({ text: z.string() }).strict();
const DocMaybeText = WorkspaceDocMetaSchema.extend({ text: z.string().optional() }).strict();
/** `GET .../instructions`: a manifest; text only with `?text=1`. */
export const WorkspaceInstructionsManifestSchema = z.object({ instructions: DocMaybeText.nullable(), standards: z.array(DocMaybeText) }).strict();
/** `GET /v1/pack/skills`: the live pack-wide skills (a doc's `name` is the skill id); text only with `?text=1`. */
export const PackSkillListSchema = z.object({ skills: z.array(DocMaybeText) }).strict();
const DocText = z
  .string()
  .refine((t) => new TextEncoder().encode(t).length <= INSTRUCTIONS_MAX_BYTES, { message: `text over ${INSTRUCTIONS_MAX_BYTES} bytes` });
export const WorkspaceDocPutBodySchema = z.object({ text: DocText, basedOnRevision: Rev }).strict();
export const WorkspaceDocDeleteQuerySchema = z.object({ basedOnRevision: z.coerce.number().int().nonnegative() }).strict();
export const WorkspaceDocPutResponseSchema = z.object({ revision: Rev }).strict();
export const WorkspaceDocRevisionsSchema = z.object({ items: z.array(WorkspaceDocSchema), next: z.string().nullable() }).strict();
export type WorkspaceDocMeta = z.infer<typeof WorkspaceDocMetaSchema>;
export type WorkspaceDoc = z.infer<typeof WorkspaceDocSchema>;
export type WorkspaceInstructionsManifest = z.infer<typeof WorkspaceInstructionsManifestSchema>;
export type WorkspaceDocPutBody = z.infer<typeof WorkspaceDocPutBodySchema>;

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

// ---- branch tree (graph, 0119 implementation notes) --------------------------------------------------------------
export const WorkspaceBranchKindSchema = z.enum(["home", "feature", "task"]);
export const WorkspaceBranchSchema = z.object({
  name: z.string(),
  kind: WorkspaceBranchKindSchema,
  /** The branch it hangs off in the tree: null for the home branch. */
  parent: z.string().nullable(),
  /** The worktree directory holding it, null when no worktree has it checked out. */
  path: z.string().nullable(),
  ahead: z.number().int().nonnegative(),
  behind: z.number().int().nonnegative(),
  merged: z.boolean(),
  tip: z.string(),
  subject: z.string().optional(),
  /** The live thread working in this branch's worktree. */
  thread: z.string().optional(),
  /** The work item named by a `feat/<id>-` branch. */
  workId: z.string().optional(),
});
export const WorkspaceBranchesSchema = z.object({
  workspace: z.string(),
  home: z.string(),
  branches: z.array(WorkspaceBranchSchema),
});
export type WorkspaceBranch = z.infer<typeof WorkspaceBranchSchema>;
export type WorkspaceBranches = z.infer<typeof WorkspaceBranchesSchema>;
