/** /v1/workspaces: create and delete through the registry (the declared KB domains follow), shape push with stale and invalid refusals, owner gates, events. */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_WORKSPACE_SHAPE, type PackFile } from "@wolfpack/protocol";
import { createHubServer, type HubServer } from "../../server.js";
import { declaredWorkspaces } from "../../ports/pack-file.js";
import { writePack } from "../../ports/pack-file.js";
import { OP, seedTokens, workerHeaders } from "../../testing/tokens.js";

let dir = "";
let hub: HubServer;
const aborts: AbortController[] = [];

const pack = (): PackFile => ({
  version: 1,
  revision: 0,
  pack: { id: "demo", name: "demo", owner: "owner" },
  devices: [],
  machines: { acme: { roles: ["worker"], channel: "stable" } },
  keys: {},
  plugins: {},
  channels: {},
  wolves: { alpha: { machine: "acme", status: "active", budget: { mode: "none" }, plugins: [] } },
});

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "hubd-workspaces-"));
  await writePack(dir, pack(), { expectRevision: 0 });
  seedTokens(dir, ["acme"]);
  hub = await createHubServer({ dataDir: dir, port: 0 });
});
afterEach(async () => {
  for (const a of aborts.splice(0)) a.abort();
  await hub.close();
  rmSync(dir, { recursive: true, force: true });
});

const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = OP) =>
  fetch(hub.url + path, { method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
const json = async (r: Response) => (await r.json()) as Record<string, any>;

/** The pushed shape for `workspace push`: the default shape without its revision, based on `basedOnRevision`. */
const push = (basedOnRevision: number, over: Record<string, unknown> = {}) => {
  const { revision: _r, roles: _roles, ...rest } = DEFAULT_WORKSPACE_SHAPE as unknown as Record<string, unknown>;
  return { shape: { ...rest, basedOnRevision, ...over } };
};

function events() {
  const ac = new AbortController();
  aborts.push(ac);
  const frames: any[] = [];
  void (async () => {
    const r = await fetch(hub.url + "/v1/events?types=workspace.*", { headers: OP, signal: ac.signal });
    const reader = r.body!.getReader();
    const dec = new TextDecoder();
    let buf = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        buf += dec.decode(value, { stream: true });
        let i: number;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const d = /^data: (.*)$/m.exec(buf.slice(0, i));
          buf = buf.slice(i + 2);
          if (d) frames.push(JSON.parse(d[1]!));
        }
      }
    } catch {
      /* aborted */
    }
  })();
  return frames;
}
async function until(cond: () => unknown, what: string) {
  const end = Date.now() + 4000;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}

describe("workspace routes", () => {
  it("creates a workspace with the default shape, declares it as a KB domain, lists it and deletes it", async () => {
    const created = await call("POST", "/v1/workspaces", { name: "ranger", label: "Ranger" });
    expect(created.status).toBe(201);
    const view = await json(created);
    expect(view).toMatchObject({ id: "ranger", name: "ranger", label: "Ranger", revision: 1 });
    expect(view.shape.kinds.map((k: { name: string }) => k.name)).toContain("feature");
    expect(Object.keys(declaredWorkspaces(dir))).toContain("ranger");

    expect((await call("POST", "/v1/workspaces", { name: "ranger" })).status).toBe(409);

    const list = await json(await call("GET", "/v1/workspaces"));
    expect(list).toMatchObject({ next: null, items: [{ id: "ranger", name: "ranger", revision: 1 }] });
    expect((await json(await call("GET", "/v1/workspaces/ranger"))).shape.revision).toBe(1);

    expect(await json(await call("DELETE", "/v1/workspaces/ranger"))).toEqual({ deleted: "ranger" });
    expect(Object.keys(declaredWorkspaces(dir))).not.toContain("ranger");
    expect((await call("GET", "/v1/workspaces/ranger")).status).toBe(404);
  });

  it("pushes a shape: bumps the revision, refuses a stale push and an invalid shape, and emits workspace.shape-changed", async () => {
    await call("POST", "/v1/workspaces", { name: "ranger" });
    const frames = events();

    const ok = await call("PUT", "/v1/workspaces/ranger/shape", push(1, { placement: { maxDeliverableDepth: 3 } }));
    expect(ok.status).toBe(200);
    const done = await json(ok);
    expect(done.revision).toBe(2);
    expect(done.shape.placement.maxDeliverableDepth).toBe(3);
    await until(() => frames.some((f) => f.type === "workspace.shape-changed"), "shape-changed event");
    const ev = frames.filter((f) => f.type === "workspace.shape-changed").at(-1);
    expect(ev).toMatchObject({ workspace: "ranger", data: { workspace: "ranger", revision: 2, previous: 1 } });

    const stale = await call("PUT", "/v1/workspaces/ranger/shape", push(1));
    expect(stale.status).toBe(409);

    const noUnit = push(2, { kinds: [{ name: "feature", role: "deliverable", parents: [], needsCriteria: false }] });
    const bad = await call("PUT", "/v1/workspaces/ranger/shape", noUnit);
    expect(bad.status).toBe(400);
    expect((await json(await call("GET", "/v1/workspaces/ranger"))).revision).toBe(2);
  });

  it("serves roles derived from pack.yaml, follows a pack change at once, and refuses a hand-edited roles map", async () => {
    await call("POST", "/v1/workspaces", { name: "ranger" });
    expect((await json(await call("GET", "/v1/workspaces/ranger"))).shape.roles).toEqual({});
    const tag = (await call("GET", "/v1/pack")).headers.get("etag")!;
    const patched = await call("PATCH", "/v1/pack", { patch: { wolves: { alpha: { roles: { ranger: "librarian" } } } } }, { ...OP, "If-Match": tag });
    expect(patched.status).toBe(200);
    expect((await json(await call("GET", "/v1/workspaces/ranger"))).shape.roles).toEqual({ alpha: "librarian" });
    const hand = await call("PATCH", "/v1/workspaces/ranger", { settings: { roles: { alpha: "reader" } } });
    expect(hand.status).toBe(400);
    expect((await json(await call("GET", "/v1/workspaces/ranger"))).shape.roles).toEqual({ alpha: "librarian" });
  });

  it("changes gates and settings for the owner only, and a worker token cannot write", async () => {
    await call("POST", "/v1/workspaces", { name: "ranger" });
    const r = await call("PATCH", "/v1/workspaces/ranger", { settings: { label: "Ranger", gates: { graduate: "none", archive: "owner", reassign: "owner" } } });
    expect(r.status).toBe(200);
    const view = await json(r);
    expect(view.label).toBe("Ranger");
    expect(view.shape.gates.graduate).toBe("none");
    expect(view.revision).toBe(2);

    const w = workerHeaders("acme");
    expect((await call("PATCH", "/v1/workspaces/ranger", { settings: { label: "x" } }, w)).status).toBe(403);
    expect((await call("PUT", "/v1/workspaces/ranger/shape", push(2), w)).status).toBe(403);
    expect((await call("POST", "/v1/workspaces", { name: "howler" }, w)).status).toBe(403);
    expect((await call("DELETE", "/v1/workspaces/ranger", undefined, w)).status).toBe(403);
    expect((await call("GET", "/v1/workspaces/ranger", undefined, w)).status).toBe(200);
  });
});
