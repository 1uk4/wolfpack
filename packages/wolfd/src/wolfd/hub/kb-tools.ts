/** kb_map, kb_read and kb_search: read-only tools over the local kb-mirror, for the wolf and (listed in a profile's `tools:`) its sub-agents. */
import { adaptToDurable } from "@wolfpack/engine/providers/durable.js";
import { Type, defineExtension, defineTool, type Tool, type ToolResult } from "@wolfpack/engine/extension";
import type { Extension } from "@earendil-works/pi-durable";
import { kb } from "../adapters/kb.js";
import { fetchKbEntryFromHub } from "./kb-hub-fetch.js";
import type { KbMirror } from "@wolfpack/kb-read";
const { KbMirror: KbMirrorImpl, formatKbSearchLines, normalizeKbId } = kb();

const text = (t: string, isError = false): ToolResult => ({ content: [{ type: "text", text: t }], ...(isError ? { isError } : {}) });

export function createKbTools(mirror: KbMirror, hub?: { url: string; token: string; fetch?: typeof fetch }): Tool[] {
  return [
    defineTool({
      name: "kb_map",
      description:
        "Browse the knowledge base. No arguments: your domains with entry counts. {domain}: its top-level sections (id, title, description, entry count, child section ids). {domain, section}: that section's child sections and entries (id, title, one line).",
      parameters: Type.Object({
        domain: Type.Optional(Type.String()),
        section: Type.Optional(Type.String({ description: "A section id from kb_map, e.g. sec-wolfpack-unplaced." })),
      }),
      execute: async (a) => {
        const raw = a as { domain?: string; section?: string };
        const domain = normalizeKbId(raw.domain) || undefined;
        const section = normalizeKbId(raw.section) || undefined;
        try {
          return text(await mirror.map(domain, section));
        } catch (e) {
          return text(`kb_map failed: ${(e as Error).message}`, true);
        }
      },
    }),
    defineTool({
      name: "kb_read",
      description: "Read one knowledge-base entry by id (kb-<domain>-<id>): frontmatter and body.",
      parameters: Type.Object({ id: Type.String() }),
      execute: async (a) => {
        const id = normalizeKbId((a as { id: unknown }).id);
        try {
          const r = await mirror.read(id);
          if (r !== undefined) return text(r);
          const why = await mirror.missReason(id);
          if (hub && why.kind !== "not-subscribed" && mirror.domainOf(id)) {
            const h = await fetchKbEntryFromHub(hub, id, hub.fetch);
            return h.ok ? text(h.text) : text(`${why.message} Hub fallback failed: ${h.error}.`, true);
          }
          return text(why.message, true);
        } catch (e) {
          return text(`kb_read failed: ${(e as Error).message}`, true);
        }
      },
    }),
    defineTool({
      name: "kb_search",
      description:
        "Search the knowledge base by words in title, summary and body, everywhere or in one section. Returns entry ids with title, one line and section, best first, some with the matching passage.",
      parameters: Type.Object({
        query: Type.String(),
        domain: Type.Optional(Type.String()),
        section: Type.Optional(
          Type.String({
            description: "Section title or id, subsections included. Outside matches are added, marked, when they are much better or nothing inside matches.",
          }),
        ),
        limit: Type.Optional(Type.Number({ description: "Default 10." })),
      }),
      execute: async (a) => {
        const { query, limit } = a as { query: string; limit?: number };
        const domain = normalizeKbId((a as { domain?: unknown }).domain) || undefined;
        const section = normalizeKbId((a as { section?: unknown }).section) || undefined;
        try {
          const { hits, note } = section
            ? await mirror.searchSection(query, section, domain, limit ?? 10)
            : { hits: await mirror.search(query, domain, limit ?? 10), note: undefined };
          if (!hits.length && !note) {
            const why = await mirror.missReason();
            if (why.kind === "no-mirror") return text(why.message, true);
          }
          return text(formatKbSearchLines(hits, note));
        } catch (e) {
          return text(`kb_search failed: ${(e as Error).message}`, true);
        }
      },
    }),
  ];
}

export function createKbToolsExtension(
  domainsRoot: string,
  config: { wolfDen: string; wolfName: string; domains: string[]; onCardTool?: (name: string) => void; hub?: { url: string; token: string } },
): Extension {
  return adaptToDurable(defineExtension({ name: "wolfd-kb", tools: createKbTools(new KbMirrorImpl(domainsRoot, config.domains), config.hub) }), config);
}
