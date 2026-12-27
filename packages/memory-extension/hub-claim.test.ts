/** task_claim (start) / task_release / task_bind (a feature binds locally, no claim) against a real hubd over HTTP (127.0.0.1, port 0, temp data dir, throwaway tokens). */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWork } from "@wolfpack/kb-store/client";
import { createHubServer, type HubServer } from "../../packages/hubd/src/server.js";
import { hubRoots } from "../../packages/hubd/src/ports/layout.js";
import { FIXTURE_DOMAIN, seedFixture } from "../../packages/hubd/src/testing/fixture.js";
import { OP, seedTokens, workerTokenFor } from "../../packages/hubd/src/testing/tokens.js";
import { packSeeder } from "../../packages/hubd/src/testing/pack-seed.js";
import createTasksExtension, { hubErrorText } from "./unified-tasks.js";

const KEY = workerTokenFor("h-wolf-a"); // wolf-a's worker token: must never show up in error text
type Item = Record<string, any>;
const dirs: string[] = [];
let hub: HubServer;
let featureId: string;
let hubRoots_: ReturnType<typeof hubRoots>;
let taskId: string;
let local: Map<string, Item>;
const realFetch = globalThis.fetch;
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
const LOCAL = "http://127.0.0.1:1";

/** The wolf's local Work API (fake) for /work on LOCAL; everything else (the hub) goes over the real network. */
async function fetchImpl(url: string | URL, init: RequestInit = {}) {
  if (!String(url).startsWith(LOCAL)) return realFetch(url, init);
  const m = new URL(String(url)).pathname.replace(/^\/v1\/work\/?/, "");
  if (init.method === "GET" && m === "") return json({ items: [...local.values()] });
  const it = local.get(m);
  if (!it) return json({ error: { code: "not_found", message: "not found", requestId: "r1" } }, 404);
  if (init.method === "GET") return json({ item: it, body: it.body });
  if (init.method === "PATCH") return json({ item: it });
  return json({ error: "unsupported" }, 400);
}

function wolf(name: string, hubEnv: Record<string, string>, shared?: string) {
  const den = shared ?? mkdtempSync(join(tmpdir(), `hubclaim-${name}-`));
  if (!shared) dirs.push(den);
  const env = { PATH: process.env.PATH, WORK_ENDPOINT: LOCAL, WORK_TOKEN: "t", PI_SUBAGENT_AGENT: "", ...hubEnv } as NodeJS.ProcessEnv; // minimal base: a WOLFPACK_HUB_TOKEN in the shell must not leak in
  const ext = createTasksExtension(
    { kbRoots: { kbBase: join(den, "kb"), opsRoot: join(den, "ops"), denLocal: join(den, "kbl") } } as never,
    { wolfDen: den, wolfName: name, domains: [FIXTURE_DOMAIN], wolfConfig: {}, env } as never,
  );
  const run = async (tool: string, args: Record<string, unknown>, conversationId = 1) => {
    const r = await ext.tools!.find((t) => t.name === tool)!.execute(args as never, { cwd: den, wolfDen: den, wolfName: name, conversationId } as never);
    return { text: (r.content[0] as { text: string }).text, isError: r.isError === true };
  };
  return { run, den };
}

beforeEach(async () => {
  vi.stubGlobal("fetch", fetchImpl);
  const dir = mkdtempSync(join(tmpdir(), "hubclaim-hub-"));
  dirs.push(dir);
  seedFixture(dir);
  const roots = hubRoots(dir);
  hubRoots_ = roots;
  const mk = (kind: string, extra: Record<string, unknown> = {}) =>
    createWork(roots, { kind, domain: FIXTURE_DOMAIN, title: `${kind} x`, assignee: "howler", successCriteria: "ok", ...extra } as never).id as string;
  featureId = mk("feature", { stage: "approved" });
  taskId = mk("task", { partOf: featureId, assignee: "wolf-a", stage: "approved" });
  seedTokens(dir, ["h-wolf-a", "h-wolf-b"]);
  hub = await createHubServer({ dataDir: dir, host: "127.0.0.1", port: 0 });
  // each wolf is registered on its own host, so its host's worker token may act for it
  const seed = packSeeder(hub.url, OP);
  expect((await seed.workspace(FIXTURE_DOMAIN)).status).toBe(201); // the wolves below hold a role on it (claim needs write-items)
  for (const n of ["wolf-a", "wolf-b"]) {
    expect((await seed.machine(`h-${n}`)).status).toBe(201);
    expect((await seed.wolf(n, { host: `h-${n}`, domains: [FIXTURE_DOMAIN] })).status).toBe(201);
  }
  local = new Map([
    [
      featureId,
      { id: featureId, kind: "feature", title: "feature x", stage: "approved", domain: FIXTURE_DOMAIN, log: [], container: true, partOf: null, body: null },
    ],
    [
      taskId,
      { id: taskId, kind: "task", title: "task x", stage: "approved", domain: FIXTURE_DOMAIN, log: [], container: false, partOf: featureId, body: null },
    ],
  ]);
});
afterEach(async () => {
  await hub.close();
  vi.unstubAllGlobals();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("hub claim tools", () => {
  const cfg = (wolfName: string) => ({
    WOLFPACK_HUB_URL: hub.url,
    WOLFPACK_HUB_TOKEN: workerTokenFor(`h-${wolfName}`),
    WORK_ENDPOINT: hub.url,
    WORK_TOKEN: workerTokenFor(`h-${wolfName}`),
  });

  it("task_claim starts the assignee's unit (approved -> in_build); another wolf is refused by the reassign gate, with no hold", async () => {
    const a = wolf("wolf-a", cfg("wolf-a"));
    const b = wolf("wolf-b", cfg("wolf-b"));
    const refused = await b.run("task_claim", { id: taskId });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/not started\. Asked the owner to assign it to you: request \S+\./);
    expect(refused.text).not.toContain(KEY);
    // a non-assignee files a request instead of claiming: the item keeps its assignee and its stage
    const after = (await (await realFetch(`${hub.url}/v1/work/${taskId}`, { headers: OP })).json()) as { item: { assignee: string; stage: string } };
    expect(after.item).toMatchObject({ assignee: "wolf-a", stage: "approved" });
    const c = await a.run("task_claim", { id: taskId });
    expect(c).toMatchObject({ isError: false });
    expect(c.text).toBe(`Claimed ${taskId} (stage: in_build).`);
    const started = (await (await realFetch(`${hub.url}/v1/work/${taskId}`, { headers: OP })).json()) as { item: { assignee: string; stage: string } };
    expect(started.item).toMatchObject({ assignee: "wolf-a", stage: "in_build" }); // the assignee started its own unit: stage moved, assignee unchanged
  });

  it("task_claim and task_release name the wolf, so a host with two active wolves accepts them", async () => {
    const seed = packSeeder(hub.url, OP);
    expect((await seed.wolf("wolf-c", { host: "h-wolf-a", domains: [FIXTURE_DOMAIN] })).status).toBe(201); // second active wolf on wolf-a's host
    const mine = createWork(hubRoots_, {
      kind: "task",
      domain: FIXTURE_DOMAIN,
      title: "c task",
      assignee: "wolf-c",
      successCriteria: "ok",
      partOf: featureId,
      stage: "approved",
    } as never).id as string;
    local.set(mine, {
      id: mine,
      kind: "task",
      title: "c task",
      stage: "approved",
      domain: FIXTURE_DOMAIN,
      log: [],
      container: false,
      partOf: featureId,
      body: null,
    });
    const c = wolf("wolf-c", cfg("wolf-a"));
    const claimed = await c.run("task_claim", { id: mine });
    expect(claimed.text).toBe(`Claimed ${mine} (stage: in_build).`);
    const released = await c.run("task_release", { id: mine });
    expect(released.isError).toBe(false);
  });

  it("task_bind on a feature binds locally and never calls the hub claim; a unit binds the same way", async () => {
    const a = wolf("wolf-a", cfg("wolf-a"));
    const b = wolf("wolf-b", cfg("wolf-b"));
    const bound = await a.run("task_bind", { id: featureId });
    expect(bound.isError).toBe(false);
    expect(bound.text).toContain(`Bound to: [${featureId}]`);
    expect(bound.text).not.toContain("Claimed");
    expect((await a.run("task_query", { current: true })).text).toContain(featureId);
    // no hold on the hub: another wolf binds the same feature locally too
    expect((await b.run("task_bind", { id: featureId })).isError).toBe(false);
    const t = await b.run("task_bind", { id: taskId }, 2);
    expect(t.isError).toBe(false);
    expect(t.text).toContain(`Bound to: [${taskId}]`);
  });

  it("task_query current resolves the bound item through the focus lookup, falling back to the local binding while the SDK focus is unavailable (F13)", async () => {
    const a = wolf("wolf-a", cfg("wolf-a"));
    const seen: string[] = [];
    const spy = vi.fn(async (url: string | URL, init?: RequestInit) => {
      seen.push(String(url));
      return fetchImpl(url, init);
    });
    vi.stubGlobal("fetch", spy);
    expect((await a.run("task_bind", { id: taskId })).isError).toBe(false);
    const cur = await a.run("task_query", { current: true });
    expect(cur.isError).toBe(false);
    expect(cur.text).toContain(taskId);
    expect(cur.text).toContain("task x");
    // another conversation holds no binding: the fallback is per conversation
    expect((await a.run("task_query", { current: true }, 2)).text).not.toContain(taskId);
  });

  it("task_create, task_note and task_stage write through the hub: the item, a change Record line and the new stage are read back", async () => {
    const a = wolf("wolf-a", cfg("wolf-a"));
    const read = async (id: string) => (await (await realFetch(`${hub.url}/v1/work/${id}`, { headers: OP })).json()) as { item: Item; body: string | null };
    const created = await a.run("task_create", { kind: "task", domain: FIXTURE_DOMAIN, title: "alpha draft", successCriteria: "alpha is drafted" });
    expect(created.isError).toBe(false);
    const id = /work-[a-z0-9]+-[A-Za-z0-9]+/.exec(created.text)![0];
    expect((await read(id)).item).toMatchObject({ title: "alpha draft", kind: "task", assignee: "wolf-a", domain: FIXTURE_DOMAIN });
    const noted = await a.run("task_note", { id, text: "ranger found the cause" });
    expect(noted.isError).toBe(false);
    expect((await read(id)).body).toMatch(/\[wolf-a·change\] ranger found the cause/);
    const staged = await a.run("task_stage", { id, to: "plan" });
    expect(staged.isError).toBe(false);
    expect(staged.text).toContain(`${id} → plan`);
    expect((await read(id)).item.stage).toBe("plan");
  });

  it("passes the hub's 404 through, and a transport failure hides credentials", async () => {
    const a = wolf("wolf-a", cfg("wolf-a"));
    expect((await a.run("task_claim", { id: "work-wolfpack-nope0000" })).isError).toBe(true);
    const down = wolf("wolf-a", { WOLFPACK_HUB_URL: "http://user:secret@127.0.0.1:1", WOLFPACK_HUB_TOKEN: KEY });
    const r = await down.run("task_claim", { id: featureId });
    expect(r.isError).toBe(true);
    expect(r.text).not.toContain("secret");
    expect(r.text).not.toContain(KEY);
  });

  // An invalid wolf id blocks claim/release rather than falling back to local behaviour.
  it("an invalid wolf id is refused before any request", async () => {
    const bad = wolf("Bad_Wolf", cfg("Bad_Wolf"));
    const r = await bad.run("task_claim", { id: taskId });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("not a valid wolf id");
  });
});

describe("without a hub", () => {
  it("task_bind on a feature still binds locally; claim and release say no hub is configured", async () => {
    const w = wolf("wolf-a", { WOLFPACK_HUB_URL: "" });
    expect((await w.run("task_bind", { id: featureId })).isError).toBe(false);
    const none = wolf("wolf-a", { WOLFPACK_HUB_URL: "", WORK_ENDPOINT: "", WORK_TOKEN: "" }); // the Work endpoint is the hub's fallback: with it unset too there is none
    for (const tool of ["task_claim", "task_release"]) {
      const r = await none.run(tool, { id: taskId });
      expect(r.isError).toBe(true);
      expect(r.text).toContain("No hub configured");
    }
  });
});

describe("hubErrorText", () => {
  it("names the holder on conflict and scrubs credentials", () => {
    expect(hubErrorText({ code: "conflict", message: "m", details: { holder: "w1" } }, "work-x", "http://h")).toBe("work-x is held by w1");
    const echoed = hubErrorText(
      { code: "invalid_request", message: "bad key throwaway-key-1234 at http://h/x?api_key=throwaway-key-1234&a=1" },
      "work-x",
      "http://h",
      "throwaway-key-1234",
    );
    expect(echoed).not.toContain("throwaway-key-1234");
    expect(echoed).not.toContain("?");
    expect(hubErrorText(new TypeError("fetch failed http://u:p@h/x"), "work-x", "http://u:p@h:1/")).not.toMatch(/u:p/);
  });
});
