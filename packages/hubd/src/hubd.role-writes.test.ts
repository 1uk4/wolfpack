/** A wolf's write access is decided by its role (work-wolfpack-5VtaFVx F6-2, decision 0027): reader reads, contributor writes items, owner-assistant approves. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHubServer as createRaw, type HubServer } from "./server.js";
import { OP, OP_TOKEN, seedTokens, workerTokenFor } from "./testing/tokens.js";

const tmp: string[] = [];
const servers: HubServer[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

async function rig() {
  const dataDir = mkdtempSync(join(tmpdir(), "hubd-rolew-"));
  tmp.push(dataDir);
  seedTokens(dataDir, ["hA"]);
  const hub = await createRaw({ dataDir });
  servers.push(hub);
  const reg = (p: string, b: unknown) => fetch(hub.url + p, { method: "POST", headers: { "Content-Type": "application/json", ...OP }, body: JSON.stringify(b) });
  await reg("/v1/registry/domains", { name: "personal" });
  await reg("/v1/registry/hosts", { name: "hA" });
  for (const w of ["wa", "wb"]) await reg("/v1/registry/wolves", { name: w, host: "hA", domains: ["personal"] });
  const W = workerTokenFor("hA");
  const as = (wolf: string, method: string, path: string, body?: unknown) =>
    fetch(`${hub.url}${path}`, { method, headers: { Authorization: `Bearer ${W}`, "X-API-Key": W, "X-Wolf": wolf, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const owner = (method: string, path: string, body?: unknown) =>
    fetch(`${hub.url}${path}`, { method, headers: { "X-API-Key": OP_TOKEN, "X-Wolf": "wa", ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  /** Set one wolf's role on `personal` through pack.yaml (the only place roles live). */
  const setRole = async (wolf: string, role: string) => {
    const got = await fetch(hub.url + "/v1/pack", { headers: OP });
    const r = await fetch(hub.url + "/v1/pack", { method: "PATCH", headers: { "Content-Type": "application/json", "If-Match": got.headers.get("etag")!, ...OP }, body: JSON.stringify({ patch: { wolves: { [wolf]: { roles: { personal: role } } } } }) });
    expect(r.status).toBe(200);
  };
  const id = ((await (await owner("POST", "/v1/workapi/work", { kind: "feature", domain: "personal", title: "F", assignee: "wa", body: "x" })).json()) as { id: string }).id;
  return { as, owner, setRole, id, url: hub.url };
}
const note = { note: "hello" };

describe("item writes follow the wolf's role", () => {
  it("refuses a reader's create and patch with 403 and lets a contributor write", async () => {
    const r = await rig();
    await r.setRole("wa", "reader");
    const create = await r.as("wa", "POST", "/v1/workapi/work", { kind: "feature", domain: "personal", title: "Mine", assignee: "wa", body: "x" });
    expect(create.status).toBe(403);
    expect((await r.as("wa", "PATCH", `/v1/workapi/work/${r.id}`, note)).status).toBe(403);
    await r.setRole("wa", "contributor");
    expect((await r.as("wa", "PATCH", `/v1/workapi/work/${r.id}`, note)).status).toBe(200);
    expect((await r.as("wa", "POST", "/v1/workapi/work", { kind: "feature", domain: "personal", title: "Mine", assignee: "wa", body: "x" })).status).toBe(201);
  });

  it("refuses claim and unclaim from a reader; a contributor can start its own item", async () => {
    const r = await rig();
    const made = await r.owner("POST", "/v1/workapi/work", { kind: "task", domain: "personal", title: "T", assignee: "wa", body: "x", successCriteria: "ok" });
    const tid = ((await made.json()) as { id: string }).id;
    expect((await r.owner("PATCH", `/v1/workapi/work/${tid}`, { stage: "approved" })).status).toBe(200);
    await r.setRole("wa", "reader");
    const me = { wolf: "wa" };
    expect((await r.as("wa", "POST", `/v1/work/${tid}/claim`, me)).status).toBe(403);
    expect((await r.as("wa", "POST", `/v1/work/${tid}/unclaim`, me)).status).toBe(403);
    await r.setRole("wa", "contributor");
    expect((await r.as("wa", "POST", `/v1/work/${tid}/claim`, me)).status).toBe(200);
  });

  it("an owner token keeps full access whatever the pack says", async () => {
    const r = await rig();
    await r.setRole("wa", "reader");
    expect((await r.owner("PATCH", `/v1/workapi/work/${r.id}`, note)).status).toBe(200);
  });
});

describe("approvals follow the wolf's role", () => {
  const fileArchive = (r: Awaited<ReturnType<typeof rig>>) => r.as("wa", "POST", `/v1/work/${r.id}/requests`, { wolf: "wa", kind: "archive" });

  it("a reassign request to a wolf without write-items on the workspace cannot be approved", async () => {
    const r = await rig();
    await r.setRole("wb", "reader");
    const filed = await r.as("wa", "POST", `/v1/work/${r.id}/requests`, { wolf: "wa", kind: "reassign", target: "wb" });
    expect(filed.status).toBe(201);
    const rid = ((await filed.json()) as { request: { id: string } }).request.id;
    const decide = () => fetch(`${r.url}/v1/work/requests/${rid}/approve`, { method: "POST", headers: OP });
    expect((await decide()).status).toBe(400);
    await r.setRole("wb", "contributor");
    expect((await decide()).status).toBe(200);
  });

  it("a reader cannot file a request, a contributor can; only an owner-assistant on the workspace can decide it, never its own request", async () => {
    const r = await rig();
    await r.setRole("wa", "reader");
    expect((await fileArchive(r)).status).toBe(403);
    await r.setRole("wa", "contributor");
    const filed = await fileArchive(r);
    expect(filed.status).toBe(201);
    const rid = ((await filed.json()) as { request: { id: string } }).request.id;
    const approve = (wolf: string) => r.as(wolf, "POST", `/v1/work/requests/${rid}/approve`);
    await r.setRole("wb", "contributor");
    expect((await approve("wb")).status).toBe(403);
    await r.setRole("wa", "owner-assistant");
    expect((await approve("wa")).status).toBe(403); // its own request
    await r.setRole("wb", "owner-assistant");
    const done = await approve("wb");
    expect(done.status).toBe(200);
    expect(((await done.json()) as { request: { status: string } }).request.status).toBe("approved");
  });
});
