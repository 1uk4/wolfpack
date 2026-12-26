import { HttpError } from "../http-error.js";
import type { RouteDef } from "./router.js";

/** The KB routes: the graph and one entry. Read-only; a wolf without KB roots answers kb_unavailable. */
export function kbRoutes(): RouteDef[] {
  return [
    {
      key: "GET /v1/wolves/:name/kb/graph",
      wolfScoped: true,
      handler: async (c) => {
        const { svc } = c;
        const roots = svc.kbRoots();
        const flag = (k: string): boolean => {
          const v = c.url.searchParams.get(k);
          if (v === null || v === "false") return false;
          if (v === "true") return true;
          throw new HttpError("invalid_request", `${k} must be true or false`);
        };
        const domain = c.url.searchParams.get("domain") ?? undefined;
        // The den layer is this wolf's own den only, never another wolf's; with no den it reports itself off.
        const denTopics = flag("denTopics") && svc.opts.den !== undefined;
        const den = denTopics && svc.opts.den ? { wolf: svc.name, topics: svc.memory.readDenTopics(svc.opts.den) } : undefined;
        // Work items come from the Work API; unreachable or unconfigured, the builder falls back to the KB work files.
        // Scoped to the requested domain, or one read per domain the graph covers (never the whole list).
        const work = await svc.memory.fetchWorkSources(
          svc.opts.work?.endpoint || process.env.WORK_ENDPOINT,
          svc.opts.work?.token || process.env.WORK_TOKEN,
          domain ? [domain] : svc.kb.listDomainDirs(roots.kbBase),
        );
        try {
          return c.json(200, svc.kb.buildKbGraph(roots, { domain, archivedWork: flag("archivedWork"), denTopics, den, work }));
        } catch (e) {
          if (e instanceof svc.kb.UnknownDomainError) throw new HttpError("not_found", `domain ${e.domain}`);
          throw e;
        }
      },
    },
    {
      key: "GET /v1/wolves/:name/kb/entries/:id",
      wolfScoped: true,
      handler: async (c) => {
        const { svc, params } = c;
        const roots = svc.kbRoots();
        if (!/^[A-Za-z0-9][A-Za-z0-9._~-]{0,127}$/.test(params.id)) throw new HttpError("invalid_request", "malformed entry id");
        const entry = svc.kb.readKbEntry(roots, params.id);
        if (!entry) throw new HttpError("not_found", `entry ${params.id}`);
        return c.json(200, entry);
      },
    },
  ];
}
