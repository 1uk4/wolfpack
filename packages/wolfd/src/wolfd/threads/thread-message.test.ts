/** thread_message / report_home: home talks to a feature thread, a feature thread reports to the home that opened it. */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ToolContext } from "@wolfpack/engine/extension";
import { ScriptedEngine } from "../testing/scripted-engine.js";
import { WolfServer } from "../server.js";
import { ThreadBridge, createThreadTools } from "./thread-tools.js";

const LIVE = "work-wolfpack-feat0001";
const OLD = "work-wolfpack-feat0003";
const ITEMS: Record<string, Record<string, unknown>> = {
  [LIVE]: { id: LIVE, kind: "feature", title: "Feat", stage: "in_build", domain: "wolfpack", dependsOn: [] },
  [OLD]: { id: OLD, kind: "feature", title: "Old", stage: "shipped", archived: true, domain: "wolfpack", dependsOn: [] },
};

/** An engine that records the text of every submit, so a test sees what a thread was told. */
class Recording extends ScriptedEngine {
  readonly got: string[] = [];
  override async submit(o: Parameters<ScriptedEngine["submit"]>[0]) {
    this.got.push(typeof o.input === "string" ? o.input : o.input.map((p) => (p.type === "text" ? p.text : "")).join(""));
    return super.submit(o);
  }
}

let workApi: Server | undefined;
let den: string | undefined;
let server: WolfServer | undefined;
afterEach(async () => {
  await server?.close();
  await new Promise<void>((r) => (workApi ? workApi.close(() => r()) : r()));
  if (den) rmSync(den, { recursive: true, force: true });
  workApi = den = server = undefined;
});

async function boot() {
  // A note is a Record line appended through the SDK: POST /v1/work/:id/record under the wolf's Bearer token.
  const notes: Array<{ id: string; note: string; auth?: string; apiKey?: string }> = [];
  workApi = createServer((req, res) => {
    const rec = /^\/v1\/work\/([^/]+)\/record$/.exec(req.url ?? "");
    if (req.method === "POST" && rec) {
      let b = "";
      req.on("data", (c) => (b += c));
      req.on("end", () => {
        const lines = (JSON.parse(b) as { lines: Array<{ text: string }> }).lines;
        notes.push({
          id: decodeURIComponent(rec[1]!),
          note: lines[0]!.text,
          auth: req.headers.authorization,
          apiKey: req.headers["x-api-key"] as string | undefined,
        });
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, etag: "1.1", added: 1 }));
      });
      return;
    }
    const id = decodeURIComponent((req.url ?? "").replace(/^\/v1\/work\//, ""));
    const item = ITEMS[id];
    if (!item)
      return void res
        .writeHead(404, { "content-type": "application/json" })
        .end(JSON.stringify({ error: { code: "not_found", message: "no", requestId: "r1" } }));
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ item, body: "" }));
  });
  await new Promise<void>((r) => workApi!.listen(0, "127.0.0.1", r));
  const endpoint = `http://127.0.0.1:${(workApi.address() as AddressInfo).port}`;
  den = mkdtempSync(join(tmpdir(), "wolfd-msg-"));
  let n = 0;
  const engines = new Map<string, Recording>();
  const conversations = {
    create: async () => {
      const e = new Recording({ delayMs: 20, id: `${100 + ++n}` });
      engines.set(e.id, e);
      return e;
    },
    get: async (id: string) => engines.get(id),
  };
  const home = new Recording({ delayMs: 20, id: "900" });
  const bridge = new ThreadBridge();
  server = new WolfServer({ name: "w", den, conversation: home, conversations, work: { endpoint, token: "tok" }, threadBridge: bridge });
  await server.attach();
  const url = await server.listen();
  const tools = createThreadTools(bridge, { domains: ["wolfpack"] });
  const run = (name: string, args: object, conversationId: string) =>
    tools.find((t) => t.name === name)!.execute(args as never, { conversationId } as unknown as ToolContext);
  return { bridge, home, engines, notes, run, url };
}
const textOf = (r: { content: Array<{ text?: string }> }) => r.content[0].text ?? "";

describe("thread_message", () => {
  it("starts a turn in an idle thread, steers a busy one, and refuses a closed one", async () => {
    const { bridge, run, engines, url } = await boot();
    await bridge.host!.open(LIVE, "pointer", "w/home");
    // The handoff pointer started a turn; wait for it to end so the thread is idle.
    for (let i = 0; i < 300 && bridge.host!.featureThreads()[0]?.status !== "idle"; i++) await new Promise((r) => setTimeout(r, 20));
    const feat = [...engines.values()].find((e) => e.id !== "900")!;
    expect(textOf(await run("thread_message", { workId: LIVE, text: "use plan B" }, "900"))).toContain("started");
    expect(textOf(await run("thread_message", { workId: LIVE, text: "and keep it small" }, "900"))).toContain("steered");
    expect(feat.got).toContain(`use plan B\n\n[thread-message from=home to=${LIVE}]`);
    expect(feat.got).toContain(`and keep it small\n\n[thread-message from=home to=${LIVE}]`);
    await fetch(`${url}/v1/threads?wolf=w`, { method: "POST", body: JSON.stringify({ kind: "feature", workItemId: OLD }) });
    const closed = await run("thread_message", { workId: OLD, text: "hello" }, "900");
    expect(closed.isError).toBe(true);
    expect(textOf(closed)).toContain("graduated");
  });

  it("is refused outside the home thread", async () => {
    const { bridge, run, engines } = await boot();
    await bridge.host!.open(LIVE, "pointer", "w/home");
    const feat = [...engines.values()].find((e) => e.id !== "900")!;
    const r = await run("thread_message", { workId: LIVE, text: "hi" }, feat.id);
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("home thread only");
  });
});

describe("report_home", () => {
  it("steers the report into the opener's home thread, prefixed with the work id, and notes it on the feature", async () => {
    const { bridge, run, home, engines, notes } = await boot();
    await bridge.host!.open(LIVE, "pointer", "w/home");
    const feat = [...engines.values()].find((e) => e.id !== "900")!;
    const r = await run("report_home", { text: "task one shipped" }, feat.id);
    expect(r.isError).toBeUndefined();
    expect(home.got).toContain(`Report from ${LIVE}: task one shipped\n\n[thread-message from=${LIVE} to=home]`);
    expect(notes).toEqual([{ id: LIVE, note: "Report home: task one shipped", auth: "Bearer tok", apiKey: undefined }]);
  });

  it("says so when the opener thread is gone, and delivers to home", async () => {
    const { bridge, run, home, engines } = await boot();
    await bridge.host!.open(LIVE, "pointer", "w/ghost");
    const feat = [...engines.values()].find((e) => e.id !== "900")!;
    const r = await run("report_home", { text: "done" }, feat.id);
    expect(r.isError).toBeUndefined();
    expect(textOf(r)).toContain("delivered to home");
    expect(home.got).toContain(
      `Report from ${LIVE}: done (opener thread gone, delivered to home)\n\n[thread-message from=${LIVE} to=home fallback=opener-gone]`,
    );
  });

  it("falls back to home with the same suffix when the opener thread is closed, never a raw error", async () => {
    const { bridge, run, home, engines, url } = await boot();
    await fetch(`${url}/v1/threads?wolf=w`, { method: "POST", body: JSON.stringify({ kind: "feature", workItemId: OLD }) });
    await bridge.host!.open(LIVE, "pointer", `w/feature-${OLD}`);
    const feat = [...engines.values()].find((e) => e.id !== "900" && e.got.includes("pointer"))!;
    const r = await run("report_home", { text: "done" }, feat.id);
    expect(r.isError).toBeUndefined();
    expect(home.got).toContain(
      `Report from ${LIVE}: done (opener thread gone, delivered to home)\n\n[thread-message from=${LIVE} to=home fallback=opener-gone]`,
    );
  });

  it("is refused from the home thread", async () => {
    const { run } = await boot();
    const r = await run("report_home", { text: "hi" }, "900");
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("feature thread only");
  });
});
