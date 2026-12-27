// Pure logic for the "How it works" page: lanes of a SystemMap, token estimate, edit gating, part order. Renderers stay generic over any valid map.
import { CORE_SYSTEM_MAPS, type PromptView, type SystemMap, type SystemMapChoice } from "@wolfpack/protocol";

export type MapNodeKind = "trigger" | "actor" | "code" | "model" | "store";
export interface FlowNode {
  id: string;
  kind: MapNodeKind;
  label: string;
  sub: string;
  lane: number;
  row: number;
  codeRef?: string;
  promptIds?: string[];
  promptSource?: "wolf" | "hub";
  tier?: string;
  step?: string;
  choices?: SystemMapChoice[];
}
export interface FlowLane {
  title: string;
  nodes: FlowNode[];
}

export const LANE_TITLES = ["Trigger", "Agents & services", "Model", "Results & stores"] as const;

type Raw = Omit<FlowNode, "row"> & { row?: number };

/**
 * The map's nodes in four lanes (triggers | actors and code steps | model calls | stores), each with a row. A node's own `row` wins. A node
 * without one joins the band of the first trigger that reaches it along the edges (a "reads" edge only joins nodes no chain claimed); a trigger without a row takes the next free row below the
 * hand-set ones. Nodes no trigger reaches go on a last row.
 */
export function flowLanes(m: SystemMap): FlowLane[] {
  const raw: Raw[] = [
    ...m.triggers.map((t): Raw => ({ id: t.id, kind: "trigger", label: t.label, sub: t.description, lane: 0, row: t.row, codeRef: t.codeRef })),
    ...m.actors.map((a): Raw => ({ id: a.id, kind: "actor", label: a.label, sub: a.kind, lane: 1, row: a.row, codeRef: a.codeRef, choices: a.choices })),
    ...m.codeSteps.map((c): Raw => ({ id: c.id, kind: "code", label: c.label, sub: "code", lane: 1, row: c.row, codeRef: c.codeRef })),
    ...m.modelCalls.map((c): Raw => ({
      id: c.id,
      kind: "model",
      label: c.label,
      sub: c.tier,
      lane: 2,
      row: c.row,
      codeRef: c.codeRef,
      promptIds: c.promptIds,
      promptSource: c.promptSource,
      tier: c.tier,
      step: c.step,
      choices: c.choices,
    })),
    ...m.stores.map((s): Raw => ({ id: s.id, kind: "store", label: s.label, sub: s.kind, lane: 3, row: s.row, codeRef: s.codeRef })),
  ];
  let next = raw.reduce((mx, n) => Math.max(mx, n.row ?? -1), -1) + 1;
  const band = new Map<string, number>();
  for (const t of m.triggers) {
    const row = t.row ?? next++;
    const queue = [t.id];
    for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
      if (band.has(id)) continue;
      band.set(id, row);
      for (const e of m.edges) if (e.from === id && e.label !== "reads" && !band.has(e.to)) queue.push(e.to);
    }
  }
  // What is left is only joined by "reads" edges (an input from another chain): it joins the band of the node it touches.
  for (let moved = true; moved;) {
    moved = false;
    for (const e of m.edges) {
      const a = band.get(e.from),
        b = band.get(e.to);
      if (a !== undefined && b === undefined) {
        band.set(e.to, a);
        moved = true;
      } else if (b !== undefined && a === undefined) {
        band.set(e.from, b);
        moved = true;
      }
    }
  }
  const orphan = next;
  const placed = raw.map((n): FlowNode => ({ ...n, row: n.row ?? band.get(n.id) ?? orphan }));
  return LANE_TITLES.map((title, i) => ({ title, nodes: placed.filter((n) => n.lane === i).sort((a, b) => a.row - b.row) }));
}

/** The maps to draw: the core maps bundled with the console, then any plugin maps the wolf's runtime served (a map with a core id is ignored). No route, or a failed one, is `undefined`. */
export function mapsToShow(served: readonly SystemMap[] | undefined): SystemMap[] {
  const core = new Set(CORE_SYSTEM_MAPS.map((m) => m.id));
  return [...CORE_SYSTEM_MAPS, ...(served ?? []).filter((m) => !core.has(m.id))];
}

/** True when a core map is bundled (shown with the "core" badge). */
export const isCoreMap = (id: string): boolean => CORE_SYSTEM_MAPS.some((m) => m.id === id);

/** True when a failed maps call means the wolf's runtime has no such route (404 or "no route"): an older wolfd. */
export function isMissingRoute(err: { status?: number; message?: string } | null | undefined): boolean {
  return !!err && (err.status === 404 || /no route/i.test(err.message ?? ""));
}

import { estimateTokens } from "../../../shared/ui/prompt-text";
export interface ModelRow {
  map: string;
  step: string;
  tier: string;
  tokens: number | null;
}
/** One row per model call across the maps; tokens = ≈ prompt tokens of its prompts found in the catalog, null when none is. */
export function modelRows(maps: SystemMap[], prompts: { id: string; text: string }[]): ModelRow[] {
  return maps.flatMap((m) =>
    m.modelCalls.map((c) => {
      const found = c.promptIds.map((id) => prompts.find((p) => p.id === id)).filter((p): p is { id: string; text: string } => !!p);
      return { map: m.title, step: c.label, tier: c.tier, tokens: found.length ? found.reduce((n, p) => n + estimateTokens(p.text), 0) : null };
    }),
  );
}

/** "Opus · smart": a short model name plus the tier. Without a resolved model for the tier, the tier alone. */
export function modelName(tier: string, tierModels: Record<string, string> | undefined): string {
  const id = tierModels?.[tier];
  if (!id) return tier;
  const family = /(opus|sonnet|haiku)/i.exec(id)?.[1];
  return `${family ? family[0]!.toUpperCase() + family.slice(1).toLowerCase() : id} · ${tier}`;
}

/** Only the memory consolidation prompts get an Edit button here. */
export function canEditPrompt(id: string): boolean {
  return id.startsWith("memory.consolidate-");
}
export { estimateTokens, orderParts } from "../../../shared/ui/prompt-text";

/**
 * Whether a node is a button. A model call always is (it shows its prompts, or says the prompt lives on the hub). An actor or code node is only
 * when its id is a prompt row of the wolf; `promptIds` is null while the prompts load or failed, and then it is not (the match is unknown).
 */
export function nodeOpens(n: Pick<FlowNode, "id" | "kind" | "choices">, promptIds: readonly string[] | null): boolean {
  if (n.kind === "model") return true;
  if (n.choices?.length) return !!promptIds && n.choices.some((c) => c.promptIds?.some((p) => promptIds.includes(p)));
  if (n.kind === "actor" || n.kind === "code") return !!promptIds?.includes(n.id);
  return false;
}
