/**
 * A declared map of one system: what starts it, who acts, which model calls and code steps run, what is stored, and what
 * crosses each edge. Hand-authored per system today; plugins declare the same shape later. Nodes may cite code (`codeRef`).
 */
import { z } from "zod";

const codeRef = z.string().describe("file path, optionally :line");
/** Layout hint: nodes with the same row sit on one horizontal band. Unset: the console places the node by walking from each trigger. */
const row = z.number().int().min(0).optional();

export const SystemMapTriggerSchema = z.object({
  /** A real node: edges start from it. Unique across all nodes of the map. */
  id: z.string(),
  kind: z.enum(["schedule", "event", "owner-action"]),
  /** What starts it, short: "Every 12h or 40k tokens". */
  label: z.string(),
  /** Sub-line under the label, e.g. "per wolf.yaml". */
  description: z.string(),
  codeRef: codeRef.optional(),
  row,
});
/** One of several alternative variants a node can run as (shown as chips inside one node, not as a chain). */
export const SystemMapChoiceSchema = z.object({
  id: z.string(),
  label: z.string(),
  tier: z.string().optional(),
  promptIds: z.array(z.string()).optional(),
  /** Short plain-words role, e.g. "Reads code and reports". */
  role: z.string().optional(),
  /** True when the variant runs in its own pane, false when in the background. */
  pane: z.boolean().optional(),
  tools: z.array(z.string()).optional(),
});
export const SystemMapActorSchema = z.object({
  id: z.string(),
  kind: z.enum(["wolf", "sub-agent", "hubd", "owner"]),
  label: z.string(),
  choices: z.array(SystemMapChoiceSchema).optional(),
  codeRef: codeRef.optional(),
  row,
});
export const SystemMapModelCallSchema = z.object({
  id: z.string(),
  label: z.string(),
  /** An engine step name (ENGINE_STEPS in @wolfpack/engine). */
  step: z.string(),
  tier: z.string(),
  promptIds: z.array(z.string()),
  /** Where promptIds are served from: the wolf prompt catalog (default) or the hub (hubd GET /v1/settings, HUB_PROMPT_IDS). */
  promptSource: z.enum(["wolf", "hub"]).optional(),
  choices: z.array(SystemMapChoiceSchema).optional(),
  codeRef: codeRef.optional(),
  row,
});
export const SystemMapCodeStepSchema = z.object({ id: z.string(), label: z.string(), codeRef, row });
export const SystemMapStoreSchema = z.object({
  id: z.string(),
  kind: z.enum(["thread", "den", "pool", "hub-inbox", "kb", "work-record", "usage-log"]),
  label: z.string(),
  codeRef: codeRef.optional(),
  row,
});
export const SystemMapEdgeSchema = z.object({
  from: z.string(),
  to: z.string(),
  label: z.enum(["triggers", "sends", "returns", "writes", "reads", "then"]),
  /** What crosses the edge, in words. */
  crosses: z.string(),
  /** A short plain-words condition: the edge is followed only then ("no confident section"). Absent: always. */
  when: z.string().optional(),
});

export const SystemMapSchema = z
  .object({
    id: z.string(),
    title: z.string(),
    summary: z.string(),
    /** Every way the system starts; each is a node with edges. */
    triggers: z.array(SystemMapTriggerSchema).min(1),
    actors: z.array(SystemMapActorSchema),
    modelCalls: z.array(SystemMapModelCallSchema),
    codeSteps: z.array(SystemMapCodeStepSchema),
    stores: z.array(SystemMapStoreSchema),
    edges: z.array(SystemMapEdgeSchema),
    /** How the console draws the map: lane flow (default) or a stacked context (one prompt built from blocks). */
    layout: z.enum(["flow", "stack"]).optional(),
    /** Commit or date the map was last checked against the code. */
    verifiedAgainst: z.string().optional(),
  })
  .superRefine((m, ctx) => {
    const ids = new Set<string>();
    for (const n of [...m.triggers, ...m.actors, ...m.modelCalls, ...m.codeSteps, ...m.stores]) {
      if (ids.has(n.id)) ctx.addIssue({ code: "custom", message: `duplicate node id "${n.id}"` });
      ids.add(n.id);
    }
    m.edges.forEach((e, i) => {
      for (const end of ["from", "to"] as const) {
        if (!ids.has(e[end])) ctx.addIssue({ code: "custom", path: ["edges", i, end], message: `edge ${end} references unknown node id "${e[end]}"` });
      }
    });
  });

export type SystemMap = z.infer<typeof SystemMapSchema>;
export type SystemMapTrigger = z.infer<typeof SystemMapTriggerSchema>;
export type SystemMapActor = z.infer<typeof SystemMapActorSchema>;
export type SystemMapModelCall = z.infer<typeof SystemMapModelCallSchema>;
export type SystemMapCodeStep = z.infer<typeof SystemMapCodeStepSchema>;
export type SystemMapChoice = z.infer<typeof SystemMapChoiceSchema>;
export type SystemMapStore = z.infer<typeof SystemMapStoreSchema>;
export type SystemMapEdge = z.infer<typeof SystemMapEdgeSchema>;

/** Validate a declared map; throws a ZodError naming unknown edge ends. */
export function parseSystemMap(input: unknown): SystemMap {
  return SystemMapSchema.parse(input);
}

/** GET /v1/wolves/:name/system-maps */
export const ListSystemMapsResponseSchema = z.object({ maps: z.array(SystemMapSchema) });
export type ListSystemMapsResponse = z.infer<typeof ListSystemMapsResponseSchema>;
