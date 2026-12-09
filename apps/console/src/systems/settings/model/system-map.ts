// Pure logic for the "How it works" page: lanes of a SystemMap, token estimate, edit gating, part order. Renderers stay generic over any valid map.
import type { PromptView, SystemMap } from "@wolfpack/protocol";

export type MapNodeKind = "trigger" | "actor" | "code" | "model" | "store";
export interface FlowNode { id: string; kind: MapNodeKind; label: string; sub: string; codeRef?: string; promptIds?: string[] }
export interface FlowLane { title: string; nodes: FlowNode[] }

export const LANE_TITLES = ["Trigger", "Agents & services", "Model", "Results & stores"] as const;

/** The map's nodes in four lanes: trigger | actors and code steps | model calls | stores. The trigger is the node "trigger". */
export function flowLanes(m: SystemMap): FlowLane[] {
	const trigger: FlowNode = { id: "trigger", kind: "trigger", label: m.trigger.kind, sub: m.trigger.description, codeRef: m.trigger.codeRef };
	const actors: FlowNode[] = m.actors.map((a) => ({ id: a.id, kind: "actor", label: a.label, sub: a.kind, codeRef: a.codeRef }));
	const code: FlowNode[] = m.codeSteps.map((c) => ({ id: c.id, kind: "code", label: c.label, sub: "code", codeRef: c.codeRef }));
	const model: FlowNode[] = m.modelCalls.map((c) => ({ id: c.id, kind: "model", label: c.label, sub: `${c.step} · ${c.tier}`, codeRef: c.codeRef, promptIds: c.promptIds }));
	const stores: FlowNode[] = m.stores.map((s) => ({ id: s.id, kind: "store", label: s.label, sub: s.kind, codeRef: s.codeRef }));
	return [[trigger], [...actors, ...code], model, stores].map((nodes, i) => ({ title: LANE_TITLES[i]!, nodes }));
}

/** ≈ tokens: characters / 4, rounded up. Always shown with a leading ≈. */
export function estimateTokens(text: string): number {
	return Math.ceil(text.length / 4);
}

/** Only the memory consolidation prompts get an Edit button here. */
export function canEditPrompt(id: string): boolean {
	return id.startsWith("memory.consolidate-");
}

const PART_ORDER = ["role", "task", "inputs", "rules", "examples", "output", "body"] as const;
/** Existing parts in reading order. */
export function orderParts(parts: PromptView["parts"]): NonNullable<PromptView["parts"]> {
	return [...(parts ?? [])].sort((a, b) => PART_ORDER.indexOf(a.kind) - PART_ORDER.indexOf(b.kind) || a.start - b.start);
}
