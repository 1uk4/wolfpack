/** Workspace instructions and standards (0119): revisions, conflicts, size cap, tombstones, history cap, owner-only writes, events, instructionsSource. */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_WORKSPACE_SHAPE, type PackFile } from "@wolfpack/protocol";
import { createHubServer, type HubServer } from "../../server.js";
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

const base = "/v1/workspaces/ranger/instructions";
const put = (name: string, text: string, basedOnRevision: number, headers?: Record<string, string>) =>
  call("PUT", `${base}/${name}`, { text, basedOnRevision }, headers);

describe("workspace instructions", () => {
  beforeEach(async () => {
    await call("POST", "/v1/workspaces", { name: "ranger" });
  });

  it("bumps the revision per document, lists a manifest and refuses a stale base with the current revision", async () => {
    expect(await json(await put("instructions", "# rules", 0))).toEqual({ revision: 1 });
    expect(await json(await put("instructions", "# rules v2", 1))).toEqual({ revision: 2 });
    expect(await json(await put("testing", "t", 0))).toEqual({ revision: 1 });
    const stale = await put("instructions", "late", 1);
    expect(stale.status).toBe(409);
    expect((await json(stale)).error.details).toMatchObject({ revision: "2" });
    const manifest = await json(await call("GET", `${base}?text=1`));
    expect(manifest.instructions).toMatchObject({ name: "instructions", revision: 2, text: "# rules v2", bytes: 10 });
    expect(manifest.standards.map((d: { name: string }) => d.name)).toEqual(["testing"]);
    expect((await json(await call("GET", base))).instructions.text).toBeUndefined();
    expect((await json(await call("GET", `${base}/testing`))).text).toBe("t");
    expect((await call("PUT", `${base}/Bad_Name`, { text: "x", basedOnRevision: 0 })).status).toBe(400);
    expect((await call("GET", "/v1/workspaces/nope/instructions")).status).toBe(404);
    expect((await call("PUT", `${base}/a.b`, { text: "x", basedOnRevision: 0 })).status).toBe(400);
    expect((await call("PUT", `${base}/..%2Fx`, { text: "x", basedOnRevision: 0 })).status).toBe(400);
    expect((await call("GET", `${base}/nothing/revisions`)).status).toBe(404);
  });

  it("lets only one of two concurrent writes on the same base win", async () => {
    const [a, b] = await Promise.all([put("instructions", "a", 0), put("instructions", "b", 0)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
  });

  it("refuses text over 64 KB", async () => {
    expect((await put("instructions", "x".repeat(65537), 0)).status).toBe(400);
    expect((await put("instructions", "é".repeat(32769), 0)).status).toBe(400);
    expect((await put("instructions", "x".repeat(65536), 0)).status).toBe(200);
  });

  it("tombstones a delete: the doc leaves the manifest and a stale base cannot resurrect it", async () => {
    await put("git", "g", 0);
    await put("git", "g2", 1);
    expect((await call("DELETE", `${base}/git?basedOnRevision=1`)).status).toBe(409);
    expect(await json(await call("DELETE", `${base}/git?basedOnRevision=2`))).toEqual({ revision: 3 });
    expect((await call("DELETE", `${base}/git?basedOnRevision=3`)).status).toBe(404);
    expect((await call("DELETE", `${base}/never?basedOnRevision=0`)).status).toBe(404);
    expect((await json(await call("GET", base))).standards).toEqual([]);
    expect(await json(await call("GET", `${base}/git`))).toMatchObject({ deleted: true, text: "", revision: 3 });
    expect((await put("git", "back", 2)).status).toBe(409);
  });

  it("re-creates a deleted doc with base 0 (a tombstone means absent) as latest+1, while a live doc with base 0 is still a 409", async () => {
    await put("git", "g", 0);
    expect((await put("git", "again", 0)).status).toBe(409);
    await call("DELETE", `${base}/git?basedOnRevision=1`);
    expect(await json(await put("git", "back", 0))).toEqual({ revision: 3 });
    expect(await json(await call("GET", `${base}/git`))).toMatchObject({ deleted: false, text: "back", revision: 3 });
    expect((await put("git", "again", 0)).status).toBe(409);
  });

  it("keeps the last 20 revisions, newest first", async () => {
    for (let i = 0; i < 22; i++) await put("instructions", `v${i + 1}`, i);
    const { items } = await json(await call("GET", `${base}/instructions/revisions`));
    expect(items).toHaveLength(20);
    expect(items[0]).toMatchObject({ revision: 22, text: "v22" });
    expect(items[19]).toMatchObject({ revision: 3 });
  });

  it("lets a worker token read but not write, and emits workspace.instructions-changed", async () => {
    const frames = events();
    const w = workerHeaders("acme");
    await new Promise((r) => setTimeout(r, 100));
    expect((await put("instructions", "x", 0, w)).status).toBe(403);
    expect((await call("DELETE", `${base}/instructions?basedOnRevision=0`, undefined, w)).status).toBe(403);
    await put("instructions", "x", 0);
    expect((await call("GET", base, undefined, w)).status).toBe(200);
    await until(() => frames.some((f) => f.type === "workspace.instructions-changed"), "instructions event");
    expect(frames.find((f) => f.type === "workspace.instructions-changed").data).toEqual({
      workspace: "ranger",
      name: "instructions",
      revision: 1,
      deleted: false,
    });
    await call("DELETE", `${base}/instructions?basedOnRevision=1`);
    await until(() => frames.some((f) => f.type === "workspace.instructions-changed" && f.data.deleted), "delete event");
  });

  it("sets instructionsSource through PATCH and keeps it across a shape push", async () => {
    expect((await json(await call("GET", "/v1/workspaces/ranger"))).instructionsSource).toBe("repo");
    const patched = await json(await call("PATCH", "/v1/workspaces/ranger", { settings: { instructionsSource: "hub" } }));
    expect(patched).toMatchObject({ instructionsSource: "hub", revision: 2 });
    const pushed = await call("PUT", "/v1/workspaces/ranger/shape", push(2));
    expect(pushed.status).toBe(200);
    expect((await json(await call("GET", "/v1/workspaces/ranger"))).instructionsSource).toBe("hub");
    const again = await json(await call("GET", "/v1/workspaces/ranger"));
    expect((await call("PUT", "/v1/workspaces/ranger/shape", push(again.revision, { instructionsSource: "repo" }))).status).toBe(400);
    expect((await json(await call("GET", "/v1/workspaces/ranger"))).instructionsSource).toBe("hub");
  });
});
