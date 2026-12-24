import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Engine } from "@wolfpack/engine";
import createTasksExtension from "./unified-tasks.js";

// task_create dependsOn: blockers are linked (depends_on) right after the item is created; "$n" names an earlier batch item;
// a link the hub refuses is reported and does not undo the created items.
let links: Array<{ url: string; link: unknown }>;
let n: number;
let den: string;
let ext: ReturnType<typeof createTasksExtension>;
const run = async (args: Record<string, unknown>) =>
  (await ext.tools!.find((t) => t.name === "task_create")!.execute(args, { cwd: den, wolfDen: den, wolfName: "howler", conversationId: 1 } as never)) as any;

beforeEach(() => {
  den = mkdtempSync(join(tmpdir(), "deps-"));
  links = [];
  n = 0;
  vi.stubEnv("PI_SUBAGENT_AGENT", "");
  vi.stubEnv("WORK_ENDPOINT", "http://127.0.0.1:1");
  vi.stubEnv("WORK_TOKEN", "t");
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    if (init.method === "PATCH") {
      const body = JSON.parse(String(init.body));
      if (body.link) {
        if (body.link.target === "work-demo-BAD") return new Response(JSON.stringify({ error: "no such item" }), { status: 404 });
        links.push({ url: String(url), link: body.link });
      }
      return new Response(
        JSON.stringify({ item: { id: String(url).split("/").pop(), title: "x", kind: "task", stage: "idea", domain: "demo", dependsOn: [] } }),
        { status: 200 },
      );
    }
    const body = JSON.parse(String(init.body ?? "{}"));
    const id = `work-demo-N${n++}`;
    return new Response(JSON.stringify({ item: { id, title: body.title ?? "t", kind: "task", stage: "idea", domain: "demo", dependsOn: [] } }), {
      status: 200,
    });
  });
  const engine = { call: vi.fn(), usage: { summarize: () => ({}) } } as unknown as Engine;
  ext = createTasksExtension(
    { engine: () => engine, kbRoots: { kbBase: join(den, "kbbase"), opsRoot: join(den, "ops"), denLocal: join(den, "kb") }, workLog: "fold" },
    { wolfDen: den, wolfName: "howler", domains: ["demo"], wolfConfig: {}, capabilities: { askCards: true } } as never,
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(den, { recursive: true, force: true });
});

describe("task_create dependsOn", () => {
  it("links a single created task to its blockers and says so in the reply", async () => {
    const r = await run({ kind: "task", domain: "demo", title: "b", successCriteria: "c", bind: false, dependsOn: ["work-demo-X1"] });
    expect(r.content[0].text).toContain("depends on work-demo-X1");
    expect(links.map((l) => l.link)).toEqual([{ rel: "depends_on", target: "work-demo-X1" }]);
  });

  it('resolves "$0" in a batch to the earlier created item', async () => {
    const r = await run({
      items: [
        { kind: "task", domain: "demo", title: "a", successCriteria: "c" },
        { kind: "task", domain: "demo", title: "b", successCriteria: "c", dependsOn: ["$0"] },
      ],
    });
    expect(r.content[0].text).toContain("depends on work-demo-N0");
    expect(links.map((l) => l.link)).toEqual([{ rel: "depends_on", target: "work-demo-N0" }]);
  });

  it("reports a refused link without failing the create", async () => {
    const r = await run({ kind: "task", domain: "demo", title: "b", successCriteria: "c", bind: false, dependsOn: ["work-demo-BAD", "work-demo-OK"] });
    expect(r.isError).toBeUndefined();
    expect(r.content[0].text).toContain("Created: [work-demo-N0]");
    expect(r.content[0].text).toContain("Error: depends on work-demo-BAD not linked");
    expect(r.content[0].text).toContain("depends on work-demo-OK");
  });

  it('refuses a "$n" that is the item itself or a later item, linking nothing', async () => {
    const item = (title: string, dependsOn?: string[]) => ({ kind: "task", domain: "demo", title, successCriteria: "c", dependsOn });
    const r = await run({ items: [item("a", ["$0"]), item("b", ["$2"]), item("c")] });
    expect(r.content[0].text.match(/not an earlier item/g)).toHaveLength(2);
    expect(links).toEqual([]);
  });

  it('reports a "$n" that points at an item which failed to create', async () => {
    const r = await run({
      items: [
        { kind: "task", domain: "nowhere", title: "a", successCriteria: "c" },
        { kind: "task", domain: "demo", title: "b", successCriteria: "c", dependsOn: ["$0"] },
      ],
    });
    expect(r.content[0].text).toContain("that item failed to create");
    expect(links).toEqual([]);
  });

  it("links a repeated blocker once", async () => {
    await run({ kind: "task", domain: "demo", title: "b", successCriteria: "c", bind: false, dependsOn: ["work-demo-X1", "work-demo-X1"] });
    expect(links.map((l) => l.link)).toEqual([{ rel: "depends_on", target: "work-demo-X1" }]);
  });
});
