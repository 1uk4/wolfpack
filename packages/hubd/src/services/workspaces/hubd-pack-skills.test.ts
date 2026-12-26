/** Pack-wide skills on the hub: revisions, conflicts, tombstones, validation, owner-only writes, the event. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PackFile } from "@wolfpack/protocol";
import { createHubServer, type HubServer } from "../../server.js";
import { writePack } from "../../ports/pack-file.js";
import { createTokenStore } from "../auth/auth.js";
import { bearer, OP, seedTokens, workerHeaders } from "../../testing/tokens.js";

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
  dir = mkdtempSync(join(tmpdir(), "hubd-pack-skills-"));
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

const base = "/v1/pack/skills";
const md = (description: string) => `---\ndescription: ${description}\n---\nBody\n`;
const put = (id: string, text: string, basedOnRevision: number, headers?: Record<string, string>) =>
  call("PUT", `${base}/${id}`, { text, basedOnRevision }, headers);

describe("pack skills on the hub", () => {
  it("stores skills by revision, lists them with text on request and refuses a stale base", async () => {
    expect(await json(await call("GET", base))).toEqual({ skills: [] });
    expect(await json(await put("notes", md("v1"), 0))).toEqual({ revision: 1 });
    expect(await json(await put("notes", md("v2"), 1))).toEqual({ revision: 2 });
    const stale = await put("notes", md("late"), 1);
    expect(stale.status).toBe(409);
    expect((await json(stale)).error.details).toMatchObject({ revision: "2" });
    expect((await json(await call("GET", `${base}?text=1`))).skills).toMatchObject([{ name: "notes", revision: 2, text: md("v2") }]);
    expect((await json(await call("GET", base))).skills[0].text).toBeUndefined();
    expect((await json(await call("GET", `${base}/notes`))).text).toBe(md("v2"));
    expect((await json(await call("GET", `${base}/notes/revisions`))).items.map((d: { revision: number }) => d.revision)).toEqual([2, 1]);
    expect((await call("GET", `${base}/nothing`)).status).toBe(404);
  });

  it("refuses an id or text the shared skill shape refuses", async () => {
    expect((await put("Bad_Id", md("d"), 0)).status).toBe(400);
    expect((await put("..%2Fx", md("d"), 0)).status).toBe(400);
    expect((await put("notes", "no frontmatter", 0)).status).toBe(400);
    expect((await put("notes", md("d") + "x".repeat(65536), 0)).status).toBe(400);
  });

  it("tombstones a delete", async () => {
    await put("notes", md("d"), 0);
    expect((await call("DELETE", `${base}/notes?basedOnRevision=0`)).status).toBe(409);
    expect(await json(await call("DELETE", `${base}/notes?basedOnRevision=1`))).toEqual({ revision: 2 });
    expect((await json(await call("GET", base))).skills).toEqual([]);
    expect(await json(await call("GET", `${base}/notes`))).toMatchObject({ deleted: true, text: "", revision: 2 });
    expect((await put("notes", md("back"), 1)).status).toBe(409);
    expect(await json(await put("notes", md("back"), 0))).toEqual({ revision: 3 });
  });

  it("lets only the owner write; every paired scope reads and a wolf or machine hears the change", async () => {
    const frames: any[] = [];
    const w = workerHeaders("acme");
    const ac = new AbortController();
    aborts.push(ac);
    const res = await fetch(`${hub.url}/v1/events?types=pack.*`, { headers: w, signal: ac.signal });
    void (async () => {
      const dec = new TextDecoder();
      try {
        for await (const chunk of res.body!) for (const m of dec.decode(chunk).matchAll(/^data: (.*)$/gm)) frames.push(JSON.parse(m[1]!));
      } catch {
        /* aborted */
      }
    })();
    expect((await put("notes", md("d"), 0, w)).status).toBe(403);
    expect((await call("DELETE", `${base}/notes?basedOnRevision=0`, undefined, w)).status).toBe(403);
    const store = createTokenStore(dir);
    const device = bearer(store.redeem(store.mintPairingCode({ kind: "console" }).code, "phone", "console").token);
    expect((await put("notes", md("d"), 0, device)).status).toBe(403);
    await put("notes", md("d"), 0);
    expect((await call("GET", `${base}?text=1`, undefined, w)).status).toBe(200);
    const end = Date.now() + 4000;
    while (!frames.some((f) => f.type === "pack.skills-changed") && Date.now() < end) await new Promise((r) => setTimeout(r, 15));
    expect(frames.find((f) => f.type === "pack.skills-changed")?.data).toEqual({ id: "notes", revision: 1, deleted: false });
  });
});
