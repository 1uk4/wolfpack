import { z } from "zod";
import {
  CHECKLIST_STATES,
  GRAPH_LIMITS,
  GRAPH_NODE_STATUSES,
  framePathProblem,
  graphProblem,
  parseObjectData,
  type KnownObjectType,
  type ObjectToolName,
} from "./object-views.js";

// -------------------------------------------------------- structured objects

export * from "./object-views.js";

/**
 * A structured object a wolf puts in a thread (decision now; checklist and graph later). Generic envelope: `type`
 * is an open string and `data` is validated per type by the consumer (see `parseObjectData`), so a new object type
 * is one more entry in `OBJECT_DATA_SCHEMAS` and never a protocol change. Additive (no version bump).
 */
export const ThreadObjectSchema = z.object({
  objectId: z.string().min(1),
  type: z.string(),
  /** 1 for the first upsert of `objectId` in the thread, +1 per revision. */
  rev: z.number().int().positive(),
  data: z.unknown(),
  /** History only: ordinal (1-based, per thread) of this object's LATEST upsert; orders objects by recency across reloads. */
  seq: z.number().int().positive().optional(),
  /** History only: length of the message's `text` when the object first appeared (interleaves it with the text). */
  textOffset: z.number().int().nonnegative().optional(),
  /** Additive. The agent's explicit pin state; absent = never set explicitly (auto-pin: the newest of its type is shown). */
  pinned: z.boolean().optional(),
  /** Additive. Count of the agent's explicit pin actions on this object (a `pinned` on a show call, or a `pin` call); the ordering token a client compares a local dismissal against. */
  pinRev: z.number().int().positive().optional(),
});
export type ThreadObject = z.infer<typeof ThreadObjectSchema>;

export const DecisionOptionSchema = z.object({
  id: z.string().min(1).describe("Short stable id of the option"),
  label: z.string().min(1).describe("The option, in a few words"),
  detail: z.string().optional().describe("Optional one-line elaboration"),
});

/** `data` of a `decision` object: the options weighed, the one chosen and why. Validate with `parseObjectData`. */
export const DecisionDataSchema = z.object({
  title: z.string().optional().describe("What is being decided"),
  options: z.array(DecisionOptionSchema).min(1).describe("The options considered"),
  chosen: z.string().describe("The id of the chosen option (one of the option ids)"),
  rationale: z.string().describe("Why the chosen option won"),
});

/** The `pinned` option shared by the show tools. Omitting it keeps the current pin state; a new object auto-pins (the newest of its type). */
const SHOW_PINNED = z
  .boolean()
  .optional()
  .describe(
    "Pin the card in the chat strip (true) or keep it out (false). Omit to keep the current pin state; a new object auto-pins (the newest of its type is shown)",
  );

/** Parameters of the `show_decision` tool: the decision plus the wolf-chosen id (reuse it to revise). */
export const ShowDecisionParamsSchema = DecisionDataSchema.extend({
  pinned: SHOW_PINNED,
  objectId: z.string().min(1).describe("Stable id for this decision; call again with the same id to revise it (resend the whole decision)"),
}).refine((d) => parseObjectData("decision", d) !== undefined, { message: "chosen must be the id of one of the options" });
export type ShowDecisionParams = z.infer<typeof ShowDecisionParamsSchema>;

export const ChecklistItemSchema = z.object({
  id: z.string().min(1).describe("Short stable id of the item"),
  label: z.string().min(1).describe("The step, in a few words"),
  state: z.enum(CHECKLIST_STATES).describe("todo | doing | done | skipped"),
  note: z.string().optional().describe("Optional one-line note"),
});

/** `data` of a `checklist` object. Progress (done/total) is derived on render, not sent. */
export const ChecklistDataSchema = z.object({
  title: z.string().optional().describe("What the checklist is for"),
  items: z.array(ChecklistItemSchema).min(1).describe("The items, in order"),
});

/** Parameters of the `show_checklist` tool: the checklist plus the wolf-chosen id (reuse it to revise). */
export const ShowChecklistParamsSchema = ChecklistDataSchema.extend({
  pinned: SHOW_PINNED,
  objectId: z.string().min(1).describe("Stable id for this checklist; call again with the same id to revise it (resend the whole checklist)"),
}).refine((d) => parseObjectData("checklist", d) !== undefined, { message: "item ids must be unique" });
export type ShowChecklistParams = z.infer<typeof ShowChecklistParamsSchema>;
export const GraphNodeSchema = z.object({
  id: z.string().min(1).max(GRAPH_LIMITS.id).describe("Short stable id of the node, unique in the graph"),
  label: z.string().min(1).max(GRAPH_LIMITS.label).describe("What the node is, in a few words"),
  kind: z.string().min(1).max(GRAPH_LIMITS.kind).describe("step | task | milestone (other kinds are tolerated)"),
  status: z.enum(GRAPH_NODE_STATUSES).describe("todo | doing | done | blocked | skipped"),
  detail: z.string().max(GRAPH_LIMITS.detail).optional().describe("Optional one-line elaboration"),
});
export const GraphEdgeSchema = z.object({
  from: z.string().min(1).max(GRAPH_LIMITS.id).describe("Id of the dependent node"),
  to: z.string().min(1).max(GRAPH_LIMITS.id).describe("Id of the node it depends on (must finish first)"),
});

/** `data` of a `graph` object: a plan/task DAG. Edges mean depends-on. Validate with `parseObjectData`. */
export const GraphDataSchema = z.object({
  title: z.string().optional().describe("What the graph is about"),
  nodes: z.array(GraphNodeSchema).min(1).max(GRAPH_LIMITS.nodes).describe("The steps, tasks or milestones"),
  edges: z.array(GraphEdgeSchema).max(GRAPH_LIMITS.edges).describe("`from` depends on `to`; both must be node ids, no self-loops, no duplicates, no cycles"),
});

/** Parameters of the `show_graph` tool: the graph plus the wolf-chosen id (reuse it to revise). */
export const ShowGraphParamsSchema = GraphDataSchema.extend({
  pinned: SHOW_PINNED,
  objectId: z.string().min(1).describe("Stable id for this graph; call again with the same id to revise it (resend the whole graph)"),
}).superRefine((d, ctx) => {
  const problem = graphProblem(d.nodes, d.edges);
  if (problem) ctx.addIssue({ code: "custom", message: problem });
});
export type ShowGraphParams = z.infer<typeof ShowGraphParamsSchema>;

/** Parameters of the `show_view` tool: open a work item or KB entry in the owner's viewer; reuse objectId to revise. */
export const ShowViewParamsSchema = z
  .object({
    kind: z.enum(["work-item", "kb-entry", "frame"]).describe("work-item | kb-entry | frame"),
    id: z.string().min(1).optional().describe("work-item and kb-entry: the full id (e.g. work-wolfpack-AbC1234)"),
    wolf: z.string().min(1).optional().describe("frame: your own wolf name"),
    path: z.string().min(1).optional().describe("frame: the .html file, relative to your frames dir (e.g. pack-health.html)"),
    title: z.string().optional().describe('One or two words for the chip, e.g. "Live map", "Prompts", "Usage" (longer is clipped)'),
    pinned: SHOW_PINNED,
    objectId: z
      .string()
      .min(1)
      .describe("Stable id for this view; call again with the same id to point it at something else (for a frame: to reload it after the file changed)"),
  })
  .superRefine((d, ctx) => {
    if (d.kind === "frame") {
      if (d.path === undefined) ctx.addIssue({ code: "custom", path: ["path"], message: "path is required for a frame" });
      else {
        const problem = framePathProblem(d.path);
        if (problem) ctx.addIssue({ code: "custom", path: ["path"], message: problem });
      }
      if (d.wolf === undefined) ctx.addIssue({ code: "custom", path: ["wolf"], message: "wolf is required for a frame" });
    } else if (d.id === undefined) ctx.addIssue({ code: "custom", path: ["id"], message: "id is required" });
  });
export type ShowViewParams = z.infer<typeof ShowViewParamsSchema>;

/** Parameters of the `pin` tool: pin or unpin an object already shown in this thread, without resending it. */
export const PinParamsSchema = z.object({
  objectId: z.string().min(1).describe("The objectId of a checklist, decision or graph already shown in this thread"),
  pinned: z.boolean().describe("true to show it in the chat strip, false to take it out"),
});
export type PinParams = z.infer<typeof PinParamsSchema>;
/** JSON Schema of the `pin` tool's parameters, for the tool registration. */
export function pinToolJsonSchema(): Record<string, unknown> {
  const { $schema: _omit, ...rest } = z.toJSONSchema(PinParamsSchema, { io: "input" }) as Record<string, unknown>;
  return rest;
}

/**
 * Object tools by tool name: the object type each shows and its parameter schema (zod, plus the JSON Schema a tool
 * registration hands the model). A new object type adds one entry here and one in objects.ts.
 */
export const OBJECT_TOOL_PARAMS = {
  show_decision: { type: "decision", schema: ShowDecisionParamsSchema },
  show_checklist: { type: "checklist", schema: ShowChecklistParamsSchema },
  show_graph: { type: "graph", schema: ShowGraphParamsSchema },
  show_view: { type: "view", schema: ShowViewParamsSchema },
} as const satisfies Record<ObjectToolName, { type: KnownObjectType; schema: z.ZodType }>;

/** JSON Schema of an object tool's parameters (draft 2020-12 minus `$schema`). */
export function objectToolJsonSchema(name: ObjectToolName): Record<string, unknown> {
  const { $schema: _omit, ...rest } = z.toJSONSchema(OBJECT_TOOL_PARAMS[name].schema, { io: "input" }) as Record<string, unknown>;
  return rest;
}
/** Reference to an uploaded attachment (see `uploadAttachment`), carried by `SubmitRequest.attachments`. */
