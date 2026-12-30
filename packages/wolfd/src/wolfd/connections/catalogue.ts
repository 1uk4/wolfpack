import type { ToolListing } from "@wolfpack/gateway";
import { CATALOGUE_TOOLS_MAX, CatalogueToolSchema, TOOL_DESCRIPTION_MAX, type CatalogueTool, type PublishCatalogueBody } from "@wolfpack/protocol";

const BODY_MAX_BYTES = 2 * 1024 * 1024;

const HINTS = { readOnly: "readOnlyHint", destructive: "destructiveHint", idempotent: "idempotentHint", openWorld: "openWorldHint" } as const;

const cutTo = (text: string, length: number) => text.slice(0, length).replace(/[\uD800-\uDBFF]$/, "");

function entry({ name, hash, definition }: ToolListing["tools"][number]): CatalogueTool | undefined {
  const said = typeof definition.description === "string" ? definition.description : "";
  const annotations = (definition.annotations ?? {}) as Record<string, unknown>;
  const hints = Object.fromEntries(
    Object.entries(HINTS).flatMap(([ours, theirs]) => (typeof annotations[theirs] === "boolean" ? [[ours, annotations[theirs]]] : [])),
  );
  const tool = CatalogueToolSchema.safeParse({
    name,
    description: cutTo(said, TOOL_DESCRIPTION_MAX),
    hints,
    hash,
    schemaBytes: Buffer.byteLength(JSON.stringify(definition.inputSchema ?? {})),
  });
  return tool.success ? tool.data : undefined;
}

export function catalogueBody(listing: ToolListing, capturedAt: string): PublishCatalogueBody {
  const all = listing.tools.flatMap((t) => entry(t) ?? []);
  const tools = all.slice(0, CATALOGUE_TOOLS_MAX);
  const body = (kept: CatalogueTool[]) => ({ capturedAt, tools: kept, omitted: listing.dropped.length + listing.tools.length - kept.length });
  const cut = (length: number) => tools.map((t) => ({ ...t, description: cutTo(t.description, length) }));
  const fits = (kept: CatalogueTool[]) => Buffer.byteLength(JSON.stringify(body(kept))) <= BODY_MAX_BYTES;
  if (fits(tools)) return body(tools);
  let low = 0;
  let high = TOOL_DESCRIPTION_MAX;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (fits(cut(mid))) low = mid;
    else high = mid - 1;
  }
  const short = cut(low);
  while (!fits(short)) short.pop();
  return body(short);
}
