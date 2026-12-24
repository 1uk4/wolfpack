/** A wolf's write access is decided by its role (work-wolfpack-5VtaFVx F6-2, decision 0027): reader reads, contributor writes items, deciding requests stays owner-only. */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHubServer as createRaw, type HubServer } from "../server.js";
import { OP, OP_TOKEN, seedTokens, workerTokenFor } from "../testing/tokens.js";
import { packSeeder } from "../testing/pack-seed.js";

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
  const seed = packSeeder(hub.url, OP);
  await seed.workspace("personal");
  await seed.machine("hA");
  for (const w of ["wa", "wb"]) await seed.wolf(w, { host: "hA", domains: ["personal"] });
  const W = workerTokenFor("hA");
  const as = (wolf: string, method: string, path: string, body?: unknown) =>
    fetch(`${hub.url}${path}`, {
      method,
      headers: { Authorization: `Bearer ${W}`, "X-Wolf": wolf, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  const owner = (method: string, path: string, body?: unknown) =>
    fetch(`${hub.url}${path}`, {
      method,
      headers: { Authorization: `Bearer ${OP_TOKEN}`, "X-Wolf": "wa", ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  /** Set one wolf's role on `personal` through pack.yaml (the only place roles live). */
  const setRole = async (wolf: string, role: string) => {
    const got = await fetch(hub.url + "/v1/pack", { headers: OP });
    const r = await fetch(hub.url + "/v1/pack", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "If-Match": got.headers.get("etag")!, ...OP },
      body: JSON.stringify({ patch: { wolves: { [wolf]: { roles: { personal: role } } } } }),
    });
    expect(r.status).toBe(200);
  };
  const id = (
    (await (await owner("POST", "/v1/work", { kind: "feature", domain: "personal", title: "F", assignee: "wa", body: "x" })).json()) as { item: { id: string } }
  ).item.id;
  return { as, owner, setRole, id, url: hub.url, dataDir };
}
const ledgerEvents = (dir: string) =>
  readFileSync(join(dir, "ledger", "work-events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as { type: string; by: string; hostId?: string });
const note = { note: "hello" };

describe("item writes follow the wolf's role", () => {
  it("refuses a reader's create and patch with 403 and lets a contributor write", async () => {
    const r = await rig();
    await r.setRole("wa", "reader");
    const create = await r.as("wa", "POST", "/v1/work", { kind: "feature", domain: "personal", title: "Mine", assignee: "wa", body: "x" });
    expect(create.status).toBe(403);
    expect((await r.as("wa", "PATCH", `/v1/work/${r.id}`, note)).status).toBe(403);
    await r.setRole("wa", "contributor");
    expect((await r.as("wa", "PATCH", `/v1/work/${r.id}`, note)).status).toBe(200);
    expect((await r.as("wa", "POST", "/v1/work", { kind: "feature", domain: "personal", title: "Mine", assignee: "wa", body: "x" })).status).toBe(201);
  });

  it("refuses claim and unclaim from a reader; a contributor can start its own item", async () => {
    const r = await rig();
    const made = await r.owner("POST", "/v1/work", { kind: "task", domain: "personal", title: "T", assignee: "wa", body: "x", successCriteria: "ok" });
    const tid = ((await made.json()) as { item: { id: string } }).item.id;
    expect((await r.owner("PATCH", `/v1/work/${tid}`, { stage: "approved" })).status).toBe(200);
    await r.setRole("wa", "reader");
    const me = { wolf: "wa" };
    const refused = await r.as("wa", "PUT", `/v1/work/${tid}/hold`, me);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ error: { code: "forbidden" } }); // the same code as the PATCH gate's role refusal
    expect((await r.as("wa", "DELETE", `/v1/work/${tid}/hold`, me)).status).toBe(403);
    await r.setRole("wa", "contributor");
    expect((await r.as("wa", "PUT", `/v1/work/${tid}/hold`, me)).status).toBe(200);
  });

  it("an owner token keeps full access whatever the pack says", async () => {
    const r = await rig();
    await r.setRole("wa", "reader");
    expect((await r.owner("PATCH", `/v1/work/${r.id}`, note)).status).toBe(200);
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

  it("a reader cannot file a request, a contributor can; no wolf role decides it, even an owner-assistant (owner-only)", async () => {
    const r = await rig();
    await r.setRole("wa", "reader");
    expect((await fileArchive(r)).status).toBe(403);
    await r.setRole("wa", "contributor");
    const filed = await fileArchive(r);
    expect(filed.status).toBe(201);
    const rid = ((await filed.json()) as { request: { id: string } }).request.id;
    await r.setRole("wb", "owner-assistant");
    for (const verb of ["approve", "reject"]) {
      const res = await r.as("wb", "POST", `/v1/work/requests/${rid}/${verb}`);
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ error: { code: "forbidden", details: { reason: "request_forbidden" } } });
    }
    const owner = await fetch(`${r.url}/v1/work/requests/${rid}/approve`, { method: "POST", headers: OP });
    expect(owner.status).toBe(200);
  });
});

describe("/v1/work gates a worker token by role and assignee", () => {
  const ledgerOf = (url: string) =>
    fetch(`${url}/v1/work?fields=summary`, { headers: OP })
      .then((x) => x.text())
      .then((t) => t.replace(/"requestId":"[^"]*"/g, ""));

  it("same allow/deny over both routes: role, assignee, note exemption, record, create", async () => {
    const r = await rig();
    const patch = (route: string, wolf: string, body: unknown) => r.as(wolf, "PATCH", `${route}/${r.id}`, body);
    await r.setRole("wa", "reader");
    for (const route of ["/v1/work"]) expect((await patch(route, "wa", { title: "T1" })).status).toBe(403);
    await r.setRole("wa", "contributor");
    await r.setRole("wb", "contributor");
    for (const route of ["/v1/work"]) {
      expect((await patch(route, "wb", { title: "T2" })).status).toBe(403); // not the assignee
      expect((await patch(route, "wb", { note: "hi" })).status).toBe(200); // a note is open to any writer
      expect((await patch(route, "wa", { title: "T3" })).status).toBe(200);
    }
    await r.setRole("wa", "reader");
    expect(
      (await r.as("wa", "POST", `/v1/work/${r.id}/record`, { lines: [{ at: "2026-12-01T10:00:00Z", src: "wa", kind: "change", text: "x", ids: ["n1"] }] }))
        .status,
    ).toBe(403);
    expect((await r.as("wa", "POST", "/v1/work", { kind: "feature", domain: "personal", title: "Mine", assignee: "wa", body: "x" })).status).toBe(403);
  });

  it("a batch touching a forbidden item refuses the whole batch and leaves the items unchanged", async () => {
    const r = await rig();
    await r.setRole("wa", "contributor");
    const other = (
      (await (await r.owner("POST", "/v1/work", { kind: "feature", domain: "personal", title: "O", assignee: "wb", body: "x" })).json()) as {
        item: { id: string };
      }
    ).item.id;
    const before = await ledgerOf(r.url);
    const res = await r.as("wa", "PATCH", "/v1/work", {
      ops: [
        { id: r.id, if_match: "*", title: "ok" },
        { id: other, if_match: "*", title: "no" },
      ],
    });
    expect(res.status).toBe(403);
    expect(await ledgerOf(r.url)).toBe(before);
  });

  it("a replayed accepted archive returns its first answer even after the gate turns to owner", async () => {
    const r = await rig();
    await r.setRole("wa", "contributor");
    const gates = (archive: string) =>
      fetch(`${r.url}/v1/workspaces/personal`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...OP },
        body: JSON.stringify({ settings: { gates: { graduate: "owner", archive, reassign: "owner" } } }),
      });
    expect((await gates("none")).status).toBe(200);
    const send = () =>
      fetch(`${r.url}/v1/work/${r.id}`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${workerTokenFor("hA")}`, "X-Wolf": "wa", "Content-Type": "application/json", "Idempotency-Key": "k-arch" },
        body: JSON.stringify({ stage: "archived" }),
      });
    const first = await send();
    expect(first.status).toBe(200);
    const firstBody = await first.text();
    expect((await gates("owner")).status).toBe(200);
    const again = await send();
    expect(again.status).toBe(200);
    expect(await again.text()).toBe(firstBody);
  });

  it("graduate by a non-assignee wolf is refused, and the assignee needs the graduate gate to be none", async () => {
    const r = await rig();
    await r.setRole("wa", "contributor");
    await r.setRole("wb", "contributor");
    const stranger = await r.as("wb", "POST", `/v1/work/${r.id}/graduate`);
    expect(stranger.status).toBe(403);
    const assignee = await r.as("wa", "POST", `/v1/work/${r.id}/graduate`); // the default gate is owner: file a request instead
    expect(assignee.status).toBe(403);
    expect(await assignee.json()).toMatchObject({ error: { code: "forbidden", details: { reason: "request_forbidden" } } });
    expect(((await (await r.owner("GET", `/v1/work/${r.id}`)).json()) as { item: { graduated?: unknown } }).item.graduated).toBeFalsy();
  });

  it("a refused write is not stored under its Idempotency-Key", async () => {
    const r = await rig();
    await r.setRole("wb", "contributor");
    const send = () =>
      fetch(`${r.url}/v1/work/${r.id}`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${workerTokenFor("hA")}`, "X-Wolf": "wb", "Content-Type": "application/json", "Idempotency-Key": "k-1" },
        body: JSON.stringify({ title: "no" }),
      });
    expect((await send()).status).toBe(403);
    expect((await send()).status).toBe(403);
  });

  it("ledger events from a machine token name the wolf in `by` and keep the machine in hostId", async () => {
    const r = await rig();
    await r.setRole("wb", "contributor");
    expect((await r.as("wb", "POST", "/v1/work", { kind: "feature", domain: "personal", title: "Mine", assignee: "wb", body: "x" })).status).toBe(201);
    expect((await r.as("wb", "PATCH", `/v1/work/${r.id}`, { note: "n" })).status).toBe(200);
    const mine = ledgerEvents(r.dataDir).filter((e) => e.hostId === "hA");
    expect(mine.length).toBeGreaterThan(1);
    expect(mine.map((e) => e.by)).toEqual(mine.map(() => "wb"));
  });

  it("a named wolf that is not on the token's machine is refused", async () => {
    const r = await rig();
    expect((await r.as("nobody", "PATCH", `/v1/work/${r.id}`, { note: "x" })).status).toBe(403);
  });

});
