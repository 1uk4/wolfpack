/**
 * The workspace shape on the wire (design 01, 05 §5). Strict: no paths, branch names or content, extra keys refused.
 * Vocabulary and the semantic checks (unit kind, done and closed stages) live in @wolfpack/work; this is the wire schema.
 */
import { ADAPTER_KINDS, CAPABILITIES, GATE_VALUES, PHASES, ROLES, SHAPE_VERSION, validateShape, type WorkspaceShape } from "@wolfpack/work";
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

const AdapterShapeSchema = z.object({ kind: z.enum(ADAPTER_KINDS), capabilities: CapabilitiesSchema }).strict();
const PlacementSchema = z.object({ maxDeliverableDepth: z.number().int().min(1).max(10) }).strict();

const shapeFields = {
  version: z.literal(SHAPE_VERSION),
  kinds: z.array(KindDefSchema).min(1),
  stages: z.array(StageDefSchema).min(1),
  placement: PlacementSchema,
  gates: GatesSchema,
  adapter: AdapterShapeSchema,
};

function semantic(s: WorkspaceShape, ctx: z.RefinementCtx): void {
  for (const i of validateShape(s)) ctx.addIssue({ code: "custom", message: i.message, params: { shapeError: i.code } });
}

/** The shape the hub holds and serves: carries the hub-owned revision and the derived roles map (wolf -> role). */
export const WorkspaceShapeSchema = z
  .object({ ...shapeFields, revision: z.number().int().nonnegative(), roles: z.record(Name, z.string().min(1)).default({}) })
  .strict()
  .superRefine((s, ctx) => semantic(s as WorkspaceShape, ctx));

/** What `workspace push` sends: the shape from the file plus the revision it was based on. No roles (derived by the hub). */
export const WorkspaceShapePushSchema = z
  .object({ ...shapeFields, basedOnRevision: z.number().int().nonnegative() })
  .strict()
  .superRefine((s, ctx) => semantic({ ...s, revision: s.basedOnRevision, roles: {} }, ctx));

export type WorkspaceShapeWire = z.infer<typeof WorkspaceShapeSchema>;
export type WorkspaceShapePush = z.infer<typeof WorkspaceShapePushSchema>;

// Re-exported so consumers that depend on the protocol (hubd, the SDK) need no second dependency.
export {
  DEFAULT_WORKSPACE_SHAPE,
  ShapeError,
  StaleRevisionError,
  assertValidShape,
  mergeShapePush,
  validateShape,
  type PushedShape,
  type ShapeIssue,
  type WorkspaceShape,
} from "@wolfpack/work";
