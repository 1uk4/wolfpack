/** Claim (start) / unclaim: the assign gate and placement rules, the stage move, no hold, ledger shape. */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { appendWorkLedger, createWork, loadWorkState, stageWork } from "@wolfpack/kb/client";
import { createHubServer, type HubServer } from "./server.js";
import { hubRoots } from "./layout.js";
import { FIXTURE_DOMAIN, seedFixture } from "./testing/fixture.js";
import { wolfCast } from "./testing/tokens.js";

/** Credentials per wolf name (worker token of the wolf's own host) or "operator"; filled by setup(). */
let creds: Record<string, Record<string, string>> = {};
const as = (id: string, kind: "wolf" | "operator" = "wolf") => {
  const h = creds[kind === "operator" ? "operator" : id];
  if (!h) throw new Error(`no credentials for ${id}`);
  return h;
};
const tmp: string[] = [];
const servers: HubServer[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});
async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "hubd-claim-"));
  tmp.push(dir);
  const seeded = seedFixture(dir);
  const roots = hubRoots(dir);
  const mk = (kind: "task" | "feature" | "idea", extra: Record<string, unknown> = {}) =>
    createWork(roots, { kind, domain: FIXTURE_DOMAIN, title: `${kind} x`, assignee: "w1", successCriteria: "ok", ...extra } as never).id as string;
  const hub = await createHubServer({ dataDir: dir });
  servers.push(hub);
  const cast = await wolfCast(hub, ["w1", "w2", "wolf-a", "wolf-b"], FIXTURE_DOMAIN);
  creds = { operator: cast.operator, ...cast.wolves };
  const post = (path: string, actor: Record<string, string>) => fetch(hub.url + path, { method: "POST", headers: actor });
  const claimPath = (id: string) => `/v1/work/${id}/claim`;
  const unclaimPath = (id: string) => `/v1/work/${id}/unclaim`;
  return { dir, seeded, roots, mk, hub, claim: (id: string, a: Record<string, string>) => post(claimPath(id), a), unclaim: (id: string, a: Record<string, string>) => post(unclaimPath(id), a) };
}

const ledger = (dir: string) => readFileSync(join(dir, "ledger", "work-events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { type: string });

describe("hub claim (start)", () => {
  it("starts a ready unit its assignee owns: one work.staged (approved -> in_build), no work.bound, no hold", async () => {
    const s = await setup();
    const id = s.mk("task");
    stageWork(s.roots, id, "approved");
    expect((await s.claim(id, as("w1"))).status).toBe(200);
    const lines = ledger(s.dir);
    expect(lines[lines.length - 1]!.type).toBe("work.staged");
    expect(lines.some((e) => e.type === "work.bound")).toBe(false);
    const item = loadWorkState(s.roots).get(id as never)!;
    expect(item.boundBy ?? null).toBeNull();
    expect(item.stage).toBe("in_build");
    expect((await s.claim(id, as("w1"))).status).toBe(200); // already active: a no-op
  });

  it("another wolf's item goes through the reassign gate: 403, never a silent takeover", async () => {
    const s = await setup();
    const id = s.mk("task");
    stageWork(s.roots, id, "approved");
    expect((await s.claim(id, as("w2"))).status).toBe(403);
    expect(loadWorkState(s.roots).get(id as never)!.stage).toBe("approved");
  });

  it("refuses a feature, an idea and an item outside the ready or active phase; an unknown id is 404", async () => {
    const s = await setup();
    expect((await s.claim(s.seeded.feature.id, as("w1"))).status).toBe(400);
    expect((await s.claim(s.mk("idea"), as("w1"))).status).toBe(400);
    const id = s.mk("task");
    expect((await s.claim(id, as("w1"))).status).toBe(400); // plan
    stageWork(s.roots, id, "approved");
    expect((await s.claim(id, as("w1"))).status).toBe(200);
    stageWork(s.roots, id, "shipped");
    expect((await s.claim(id, as("w1"))).status).toBe(400);
    expect((await s.claim("work-wolfpack-nope0000", as("w1"))).status).toBe(404);
  });

  it("a worker token cannot claim for a wolf that is unregistered or on another host (403)", async () => {
    const s = await setup();
    const id = s.mk("task");
    stageWork(s.roots, id, "approved");
    for (const wolf of ["Bad_Id", "ghost", "w2"]) {
      const r = await fetch(s.hub.url + `/v1/work/${id}/claim`, { method: "POST", headers: { "Content-Type": "application/json", ...as("w1") }, body: JSON.stringify({ wolf }) });
      expect(r.status).toBe(403);
    }
    expect(loadWorkState(s.roots).get(id as never)!.stage).toBe("approved");
  });

  it("a host with two active wolves needs {wolf} (else 400); the named wolf starts its own item, also from a chunked body; a retired wolf is refused", async () => {
    const s = await setup();
    const id = s.mk("task", { assignee: "w1b" });
    stageWork(s.roots, id, "approved");
    const op = as("x", "operator");
    expect((await fetch(`${s.hub.url}/v1/registry/wolves`, { method: "POST", headers: { "Content-Type": "application/json", ...op }, body: JSON.stringify({ name: "w1b", host: "h-w1", domains: [FIXTURE_DOMAIN] }) })).status).toBe(201);
    const url = `${s.hub.url}/v1/work/${id}/claim`;
    expect((await fetch(url, { method: "POST", headers: as("w1") })).status).toBe(400);
    const stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"wolf":')); c.enqueue(new TextEncoder().encode('"w1b"}')); c.close(); } });
    expect((await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...as("w1") }, body: stream, duplex: "half" } as RequestInit)).status).toBe(200);
    expect(loadWorkState(s.roots).get(id as never)!.stage).toBe("in_build");
    expect((await fetch(`${s.hub.url}/v1/registry/wolves/w1b/retire`, { method: "POST", headers: op })).status).toBe(200);
    expect((await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...as("w1") }, body: JSON.stringify({ wolf: "w1b" }) })).status).toBe(403);
    const bad = await fetch(`${s.hub.url}/v1/work/${id}/unclaim`, { method: "POST", headers: { "Content-Type": "application/json", ...as("w1") }, body: "{not json" });
    expect(bad.status).toBe(400);
  });

  it("an unknown id is 404 on unclaim", async () => {
    const s = await setup();
    expect((await s.unclaim("work-wolfpack-nope0000", as("w1"))).status).toBe(404);
  });

  it("a legacy work.bound with no unbound still reads as held: others get 403 on unclaim, the operator clears it", async () => {
    const s = await setup();
    const id = s.mk("task");
    stageWork(s.roots, id, "approved");
    appendWorkLedger(s.roots, [{ type: "work.bound", id: id as never, at: "2026-09-01 10:00", wolf: "wolf-a" as never }]);
    expect(loadWorkState(s.roots).get(id as never)!.boundBy).toBe("wolf-a");
    expect((await s.unclaim(id, as("wolf-b"))).status).toBe(403);
    expect((await s.unclaim(id, as("howler", "operator"))).status).toBe(200);
    expect(loadWorkState(s.roots).get(id as never)!.boundBy).toBeNull();
  });
});
