import type { SystemMap } from "@wolfpack/protocol";

type Edge = SystemMap["edges"][number];
const EDGE_WORDS = { triggers: "triggers", sends: "sends", returns: "returns", writes: "writes to", reads: "reads from", then: "then" } as const;
/** The word on an edge: "sends prompt + inputs" into a model call from a non-model, "returns JSON" out of one. */
export function edgeWord(map: SystemMap, e: Edge): string {
  const model = (id: string): boolean => map.modelCalls.some((c) => c.id === id);
  if (e.label === "sends" && model(e.to) && !model(e.from)) return "sends prompt + inputs";
  if (e.label === "returns" && model(e.from)) return "returns JSON";
  return EDGE_WORDS[e.label];
}
/** The label as drawn: a conditional edge says when. */
export const edgeText = (map: SystemMap, e: Edge): string => (e.when ? `only if ${e.when}` : edgeWord(map, e));
/** A conditional edge is drawn dashed (a style flag for any renderer). */
export const edgeDashed = (e: Edge): boolean => e.when !== undefined;
