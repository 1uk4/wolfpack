/** A replayed write with a stale If-Match never overwrites: the hub files a needs-you card holding both versions (work-wolfpack-QH2OaKS). */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHubServer as createRaw, type HubServer } from "../../server.js";
import { loadOrCreateSigningKey } from "../../adapters/signing-key.js";
import { signToken } from "../auth/signed-token.js";
import { OP, OP_TOKEN, seedTokens, workerTokenFor } from "../../testing/tokens.js";
import { packSeeder } from "../../testing/pack-seed.js";

const tmp: string[] = [];
const servers: HubServer[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

type Card = {
  id: string;
  kind: string;
  workId: string;
  status: string;
  conflict?: { currentEtag: string; queuedIfMatch: string; card: { queued: { body: unknown } } };
};

async function rig(before?: (dataDir: string) => void) {
  const dataDir = mkdtempSync(join(tmpdir(), "hubd-conflict-"));
  tmp.push(dataDir);
  seedTokens(dataDir, ["hA"]);
  before?.(dataDir);
  const hub = await createRaw({ dataDir });
  servers.push(hub);
  const seed = packSeeder(hub.url, OP);
  await seed.workspace("personal");
  await seed.machine("hA");
  await seed.wolf("wa", { host: "hA", domains: ["personal"] });
  const W = workerTokenFor("hA");
  const work = (key: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(`${hub.url}/v1/work${path}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, "X-Wolf": "wa", ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
  const api = (method: string, path: string, key = OP_TOKEN, body?: unknown) =>
    fetch(`${hub.url}${path}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  const id = (
    (await (await work(OP_TOKEN, "POST", "", { kind: "feature", domain: "personal", title: "F", assignee: "wa", body: "x" })).json()) as {
      item: { id: string };
    }
  ).item.id;
  const read = async () => (await (await work(OP_TOKEN, "GET", `/${id}`)).json()) as { etag: string; item: Record<string, unknown> };
  const staleEtag = (await read()).etag;
  await work(OP_TOKEN, "PATCH", `/${id}`, { note: "theirs-note" }); // someone else moves the item on
  /** The wolf's queued write, replayed (or not) with the stale If-Match. */
  const send = (key: string, replay = true, token = W) =>
    work(
      token,
      "PATCH",
      `/${id}`,
      { note: "mine-note" },
      { "Idempotency-Key": key, "If-Match": `"${staleEtag}"`, ...(replay ? { "Wolfpack-Replay": "1" } : {}) },
    );
  const cards = async () => ((await (await api("GET", "/v1/work/requests?status=pending")).json()) as { requests: Card[] }).requests;
  /** How many times the queued note is on the item. */
  const mine = async () => JSON.stringify(await read()).split("mine-note").length - 1; // a note is a Record line now (F7-4)
  const filed = async (key: string) => ((await (await send(key)).json()) as { error: { details: { requestId: string } } }).error.details.requestId;
  return { url: hub.url, dataDir, W, id, api, work, send, cards, mine, staleEtag, filed };
}

describe("replay conflict card", () => {
  it("a replay with a stale If-Match files one card with both versions and applies nothing; a resend while pending reuses it", async () => {
    const r = await rig();
    const a = await r.send("k1");
    expect(a.status).toBe(409);
    const body = (await a.json()) as { error: { code: string; details: { requestId: string; status: string; etag: string } } };
    expect(body).toMatchObject({ error: { code: "conflict", details: { status: "pending" } } });
    const again = (await (await r.send("k1")).json()) as typeof body;
    expect(again.error.details.requestId).toBe(body.error.details.requestId);
    const cards = await r.cards();
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      id: body.error.details.requestId,
      kind: "conflict",
      workId: r.id,
      conflict: { currentEtag: body.error.details.etag, queuedIfMatch: r.staleEtag, card: { queued: { body: { note: "mine-note" } } } },
    });
    expect(await r.mine()).toBe(0);
  });

  it("a live (non-replay) stale write is a plain 412 with no card", async () => {
    const r = await rig();
    const a = await r.send("k2", false);
    expect(a.status).toBe(412);
    expect(((await a.json()) as { error: { details: Record<string, string> } }).error.details.requestId).toBeUndefined();
    expect(await r.cards()).toHaveLength(0);
  });

  it("approve applies the queued write once; later replays get the stored answer and never double-apply", async () => {
    const r = await rig();
    const id = await r.filed("k3");
    expect((await r.api("POST", `/v1/work/requests/${id}/approve`)).status).toBe(200);
    expect(await r.mine()).toBe(1);
    expect((await r.send("k3")).status).toBe(200);
    expect(await r.mine()).toBe(1);
    // a second approve of the decided card is refused and applies nothing
    expect((await r.api("POST", `/v1/work/requests/${id}/approve`)).status).toBe(400);
    expect(await r.mine()).toBe(1);
  });

  it("reject keeps theirs: the replay gets a terminal rejected answer and the item is unchanged", async () => {
    const r = await rig();
    const id = await r.filed("k4");
    expect((await r.api("POST", `/v1/work/requests/${id}/reject`)).status).toBe(200);
    const replay = await r.send("k4");
    expect(replay.status).toBe(409);
    expect(await replay.json()).toMatchObject({ error: { code: "conflict", details: { requestId: id, status: "rejected" } } });
    expect(await r.mine()).toBe(0);
  });

  it("a worker token cannot decide a conflict card", async () => {
    const r = await rig();
    const id = await r.filed("k5");
    expect((await r.api("POST", `/v1/work/requests/${id}/approve`, r.W)).status).toBe(403);
    expect(await r.cards()).toHaveLength(1);
  });

  it("the stored approve answer has exactly the shape of a live PATCH answer", async () => {
    const r = await rig();
    const id = await r.filed("k6");
    await r.api("POST", `/v1/work/requests/${id}/approve`);
    const stored = (await (await r.send("k6")).json()) as { item: Record<string, unknown> };
    const live = (await (await r.work(r.W, "PATCH", `/${r.id}`, { note: "live-note" })).json()) as { item: Record<string, unknown> };
    expect(Object.keys(stored).sort()).toEqual(Object.keys(live).sort());
    expect(Object.keys(stored.item).sort()).toEqual(Object.keys(live.item).sort());
  });

  it("a card stays decidable when its item is gone: reject and approve both close it", async () => {
    const r = await rig();
    const a = await r.filed("k7");
    const b = await r.filed("k8");
    expect((await r.api("DELETE", `/v1/work/${r.id}`)).status).toBe(200);
    const rej = (await (await r.api("POST", `/v1/work/requests/${a}/reject`)).json()) as { request: { status: string } };
    expect(rej.request.status).toBe("rejected");
    const app = await r.api("POST", `/v1/work/requests/${b}/approve`);
    expect(app.status).toBe(200);
    expect(((await app.json()) as { request: { status: string } }).request.status).toBe("rejected"); // cannot be applied: closed with a terminal 404 for the key
    expect(await r.cards()).toHaveLength(0);
  });

  it("a reused key with a different body while its card is pending is 422 idempotency_mismatch, not the first card", async () => {
    const r = await rig();
    await r.filed("k11");
    const other = await r.work(
      r.W,
      "PATCH",
      `/${r.id}`,
      { note: "other-note" },
      { "Idempotency-Key": "k11", "If-Match": `"${r.staleEtag}"`, "Wolfpack-Replay": "1" },
    );
    expect(other.status).toBe(422);
    expect(((await other.json()) as { error: { code: string } }).error.code).toBe("idempotency_mismatch");
    expect(await r.cards()).toHaveLength(1);
  });

  it("a write with a key via the opaque token and its resend via the signed token of the same device are one scope: replayed, applied once", async () => {
    const r = await rig();
    const signed = signToken(loadOrCreateSigningKey(r.dataDir), { iss: "default", sub: "tok-test-hA", scope: "machine:hA", jti: "j-same-device" }).token;
    const write = (token: string) => r.work(token, "PATCH", `/${r.id}`, { note: "device-note" }, { "Idempotency-Key": "k12" });
    const logged = async () => (await (await r.work(OP_TOKEN, "GET", `/${r.id}`)).text()).split("device-note").length - 1;
    expect((await write(r.W)).status).toBe(200);
    expect((await write(signed)).status).toBe(200);
    expect(await logged()).toBe(1);
  });

  it("a worker token naming an unknown wolf is refused on a keyed write", async () => {
    const make = { kind: "task", domain: "personal", title: "T", assignee: "wa" };
    const r = await rig();
    const ghost = await fetch(`${r.url}/v1/work`, {
      method: "POST",
      headers: { Authorization: `Bearer ${r.W}`, "X-Wolf": "ghost", "Content-Type": "application/json", "Idempotency-Key": "k-ghost" },
      body: JSON.stringify(make),
    });
    expect(ghost.status).toBeGreaterThanOrEqual(400);
    expect(ghost.status).toBeLessThan(500);
  });

  it("a second key gets its own card, and an archive request is not blocked by pending cards", async () => {
    const r = await rig();
    const a = await r.filed("k9");
    const b = await r.filed("k10");
    expect(b).not.toBe(a);
    expect(await r.cards()).toHaveLength(2);
    expect((await r.api("POST", `/v1/work/${r.id}/requests`, r.W, { kind: "archive", wolf: "wa" })).status).toBe(201);
  });

  it("Wolfpack-Replay is honoured only for a worker token; a worker cannot create a conflict request", async () => {
    const r = await rig();
    const owner = await r.send("k11", true, OP_TOKEN);
    expect(owner.status).toBe(412);
    expect(((await owner.json()) as { error: { details: Record<string, string> } }).error.details.requestId).toBeUndefined();
    expect(await r.cards()).toHaveLength(0);
    expect((await r.api("POST", `/v1/work/${r.id}/requests`, r.W, { kind: "conflict", wolf: "wa" })).status).toBe(400);
  });
});
