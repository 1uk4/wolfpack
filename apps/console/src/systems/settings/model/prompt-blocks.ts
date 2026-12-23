import type { PromptGraph } from "./prompt-graphs";

/** One prompt block as the Prompts page's graph knows it. `id` is the graph node id (the prompt id for a one-prompt node), stable across reloads. */
export interface PromptBlock {
  id: string;
  title: string;
  /** Where the text comes from, in words (file included). */
  source: string;
  /** Where the block sits in its graph: step number, what comes before and after. */
  flow: string;
  /** One entry per prompt the node shows; empty for a step that runs no prompt. */
  texts: Array<{ label: string; text: string }>;
  note?: string;
}

interface Row {
  id: string;
  label: string;
  text: string;
  source?: string;
  file?: string;
}

const sourceText = (r: Row): string => `${r.source === "override" ? "Edited for this wolf" : "Built in"}${r.file ? ` (${r.file})` : ""}`;

/** Every node of every graph as a block; the first graph that has an id wins. */
export function buildPromptBlocks(graphs: PromptGraph[], rows: Row[]): PromptBlock[] {
  const byId = new Map(rows.map((r) => [r.id, r] as const));
  const out = new Map<string, PromptBlock>();
  for (const g of graphs) {
    g.nodes.forEach((n, i) => {
      if (out.has(n.id)) return;
      const title = (id: string) => g.nodes.find((x) => x.id === id)?.title ?? id;
      const before = g.edges.filter((e) => e.to === n.id).map((e) => title(e.from));
      const after = g.edges.filter((e) => e.from === n.id).map((e) => title(e.to));
      const own = n.ids.map((id) => byId.get(id)).filter((r): r is Row => !!r);
      out.set(n.id, {
        id: n.id,
        title: n.title,
        source: own.length ? own.map(sourceText).join("; ") : "No prompt of its own",
        flow: `Step ${i + 1} of ${g.nodes.length} in ${g.title}.${before.length ? ` After: ${before.join(", ")}.` : ""}${after.length ? ` Before: ${after.join(", ")}.` : ""}`,
        texts: own.map((r) => ({ label: r.label, text: r.text })),
        ...(n.note ? { note: n.note } : {}),
      });
    });
  }
  return [...out.values()];
}
