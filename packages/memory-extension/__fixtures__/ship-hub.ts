// A fake hub and den for the ship recovery tests: a feature, its tasks, one unflushed note per task. Record appends dedupe by line ids.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

type Item = Record<string, any>;
export type Hub = ReturnType<typeof shipHub>;

const blank = { domain: "w", container: false, dependsOn: [], log: [], stage: "in_build", body: "## Record\n", assignee: "howler" };

export function shipHub() {
  const items = new Map<string, Item>();
  const add = (id: string, extra: Item = {}) => items.set(id, { ...blank, id, kind: "task", title: id, partOf: "work-w-F", ...extra });
  add("work-w-F", { kind: "feature", partOf: null, body: "## Outcomes\n\n<!-- rollup:children -->\n<!-- /rollup:children -->\n\n## Record\n" });
  add("work-w-T");
  for (const n of ["U", "V"]) add(`work-w-${n}`, { body: "## Record\n\n- 09:00 [x\u00b7change] did the thing <!-- src:o0 -->" });
  const hub = {
    items,
    add,
    /** True: this request finds the hub gone. */
    down: (_method: string, _path: string, _body: Item): boolean => false,
    handle(method: string, url: string, body: Item): { status: number; data: unknown } {
      const u = new URL(url, "http://hub");
      const m = decodeURIComponent(u.pathname.replace(/^\/v1\/work\/?/, ""));
      if (hub.down(method, m, body)) return { status: 503, data: { error: { code: "unavailable", message: "hub down" } } };
      if (method === "GET" && m === "") {
        const ids = u.searchParams.get("ids")?.split(",");
        const partOf = u.searchParams.get("partOf");
        const kind = u.searchParams.get("kind");
        const assignee = u.searchParams.get("assignee");
        const found = [...items.values()].filter((i) => (!ids || ids.includes(i.id)) && (!partOf || i.partOf === partOf) && (!kind || i.kind === kind) && (!assignee || i.assignee === assignee));
        return { status: 200, data: { items: found } };
      }
      const rec = method === "POST" ? /^(.+)\/record$/.exec(m) : null;
      const it = items.get(rec ? rec[1]! : m);
      if (!it) return { status: 404, data: { error: { code: "not_found", message: "not found" } } };
      if (rec) {
        const seen = new Set([...String(it.body).matchAll(/<!-- src:([^>]*?) -->/g)].flatMap((x) => x[1]!.split(",")));
        const rows = (body.lines as Array<{ src: string; kind: string; text: string; ids: string[] }>)
          .filter((l) => !l.ids.every((i) => seen.has(i)))
          .map((l) => `- 10:00 [${l.src}\u00b7${l.kind}] ${l.text} <!-- src:${l.ids.join(",")} -->`);
        if (rows.length) it.body = `${it.body}${body.group ? `\n\n### ${body.group}\n\n` : "\n"}${rows.join("\n")}`;
        return { status: 200, data: { ok: true, etag: "1.1", added: rows.length } };
      }
      if (method === "PATCH") {
        if (body.stage) it.stage = body.stage;
        if (typeof body.body === "string") it.body = body.body;
        return { status: 200, data: { item: it } };
      }
      return { status: 200, data: { item: it, body: it.body } };
    },
    fetch: async (url: string | URL, init: RequestInit = {}) => {
      const r = hub.handle(init.method ?? "GET", String(url), init.body ? JSON.parse(String(init.body)) : {});
      return new Response(JSON.stringify(r.data), { status: r.status });
    },
    /** How often the feature holds the summary of `id`. */
    summaries: (id: string) => String(items.get("work-w-F")!.body).split(`summary of ${id} <!--`).length - 1,
    /** The task's own note, written by the flush before the ship. */
    notes: (id: string) => String(items.get(id)!.body).split("did the thing").length - 1,
  };
  return hub;
}

export function seedNote(den: string, task = "work-w-T") {
  mkdirSync(join(den, ".memory", "pool"), { recursive: true });
  const at = "2026-11-09T10:00:00Z";
  writeFileSync(
    join(den, ".memory", "pool", "observations.jsonl"),
    JSON.stringify({ timestamp: at, recordedAt: at, content: "did the thing", work: task, feature: "work-w-F" }) + "\n",
  );
}
