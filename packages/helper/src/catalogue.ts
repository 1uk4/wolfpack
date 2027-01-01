import type { ListedTool } from "@wolfpack/gateway";
import { CATALOGUE_TOOLS_MAX, type CatalogueTool, CatalogueToolSchema, TOOL_DESCRIPTION_MAX } from "@wolfpack/protocol";
import { HELPER_CATALOGUE_MAX_BYTES, type HelperCatalogueBody } from "@wolfpack/protocol/helper-link";
import type { Listing } from "./backend.js";

const HINTS = { readOnly: "readOnlyHint", destructive: "destructiveHint", idempotent: "idempotentHint", openWorld: "openWorldHint" } as const;

const cutTo = (text: string, length: number) => text.slice(0, length).replace(/[\uD800-\uDBFF]$/, "");

export const descriptionOf = ({ definition }: ListedTool) =>
  cutTo(typeof definition.description === "string" ? definition.description : "", TOOL_DESCRIPTION_MAX);

function entry(tool: ListedTool): CatalogueTool | undefined {
  const annotations = (tool.definition.annotations ?? {}) as Record<string, unknown>;
  const hints = Object.fromEntries(
    Object.entries(HINTS).flatMap(([ours, theirs]) => (typeof annotations[theirs] === "boolean" ? [[ours, annotations[theirs]]] : [])),
  );
  return CatalogueToolSchema.safeParse({
    name: tool.name,
    description: descriptionOf(tool),
    hints,
    hash: tool.hash,
    schemaBytes: Buffer.byteLength(JSON.stringify(tool.definition.inputSchema ?? {})),
  }).data;
}

export function catalogueBody(
  about: { user: string; service: string; capturedAt: string },
  { tools: listed, omitted }: Listing,
  ruled: ReadonlySet<string>,
): HelperCatalogueBody {
  const all = listed.flatMap((t) => entry(t) ?? []);
  // Fits with empty descriptions whatever the names are: the gateway takes no more tools than the catalogue does.
  const kept = [...all.filter((t) => ruled.has(t.name)), ...all.filter((t) => !ruled.has(t.name))].slice(0, CATALOGUE_TOOLS_MAX);
  const body = (tools: CatalogueTool[]) => ({ ...about, tools, omitted: omitted + listed.length - tools.length });
  const cut = (length: number) => kept.map((t) => ({ ...t, description: cutTo(t.description, length) }));
  const fits = (tools: CatalogueTool[]) => Buffer.byteLength(JSON.stringify(body(tools))) <= HELPER_CATALOGUE_MAX_BYTES;
  if (fits(kept)) return body(kept);
  let low = 0;
  let high = TOOL_DESCRIPTION_MAX;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (fits(cut(mid))) low = mid;
    else high = mid - 1;
  }
  return body(cut(low));
}
