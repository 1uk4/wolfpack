/** kb_map, kb_read and kb_search: read-only tools over the local kb-mirror, for the wolf and (listed in a profile's `tools:`) its sub-agents. */
import { adaptToDurable } from "../adapters/durable.js";
import { Type, defineExtension, defineTool, type Tool, type ToolResult } from "../extension-api.js";
import type { Extension } from "@earendil-works/pi-durable";
import { KbMirror } from "../kb-mirror.js";

const text = (t: string, isError = false): ToolResult => ({ content: [{ type: "text", text: t }], ...(isError ? { isError } : {}) });

export function createKbTools(mirror: KbMirror): Tool[] {
  return [
    defineTool({
      name: "kb_map",
      description: "Browse the knowledge base. No arguments: your domains with entry counts. {domain}: its top-level sections (id, title, description, entry count, child section ids). {domain, section}: that section's child sections and entries (id, title, one line).",
      parameters: Type.Object({ domain: Type.Optional(Type.String()), section: Type.Optional(Type.String({ description: "A section id from kb_map, e.g. sec-wolfpack-unplaced." })) }),
      execute: async (a) => { const { domain, section } = a as { domain?: string; section?: string }; return text(mirror.map(domain, section)); },
    }),
    defineTool({
      name: "kb_read",
      description: "Read one knowledge-base entry by id (kb-<domain>-<id>): frontmatter and body.",
      parameters: Type.Object({ id: Type.String() }),
      execute: async (a) => { const id = String((a as { id: string }).id).trim(); const r = mirror.read(id); return r === undefined ? text(`Entry "${id}" not found (or its domain is not one of yours).`, true) : text(r); },
    }),
    defineTool({
      name: "kb_search",
      description: "Search the knowledge base by words in title, summary and body. Returns entry ids with title and one line, best first.",
      parameters: Type.Object({ query: Type.String(), domain: Type.Optional(Type.String()), limit: Type.Optional(Type.Number({ description: "Default 10." })) }),
      execute: async (a) => {
        const { query, domain, limit } = a as { query: string; domain?: string; limit?: number };
        const r = mirror.search(query, domain, limit ?? 10);
        return text(r.length ? r.map((e) => `${e.id} | ${e.title} | ${e.summary}`).join("\n") : "No matching entries.");
      },
    }),
  ];
}

export function createKbToolsExtension(domainsRoot: string, config: { wolfDen: string; wolfName: string; domains: string[]; onCardTool?: (name: string) => void }): Extension {
  return adaptToDurable(defineExtension({ name: "wolfd-kb", tools: createKbTools(new KbMirror(domainsRoot, config.domains)) }), config);
}
