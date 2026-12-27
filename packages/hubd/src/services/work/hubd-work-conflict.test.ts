/** F7-3: a replayed stale write on /v1/work files one F1c conflict card per queued write; approve reapplies, reject discards. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHubServer as createRaw, type HubServer } from "../../server.js";
import { OP_TOKEN, bearer, registerWolfOnHost, seedTokens, workerTokenFor } from "../../testing/tokens.js";
import { seedFixture } from "../../testing/fixture.js";

const tmp: string[] = [];
const servers: HubServer[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

type Card = { id: string; kind: string; workId: string; status: string; conflict?: Record<string, any> };

async function rig(before?: (dataDir: string, tasks: string[]) => void) {
  const dataDir = mkdtempSync(join(tmpdir(), "hubd-wconflict-"));
  tmp.push(dataDir);
  const seeded = seedFixture(dataDir);
  seedTokens(dataDir, ["ha"]);
  before?.(dataDir, seeded.tasks);
  const hub = await createRaw({ dataDir });
  servers.push(hub);
  // The fixture tasks are howler's: a worker token acts only as a registered wolf holding a write role (work-wolfpack-AuW1yc4).
  await registerWolfOnHost(hub, bearer(OP_TOKEN), "howler", "ha");
  const W = workerTokenFor("ha");
  const call = (token: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(hub.url + path, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const [a, b] = seeded.tasks as [string, string];
  const etagOf = async (id: string) => ((await (await call(OP_TOKEN, "GET", `/v1/work/${id}`)).json()) as { etag: string }).etag;
  const stale = await etagOf(a);
  const staleB = await etagOf(b);
  await call(OP_TOKEN, "PATCH", `/v1/work/${a}`, { note: "theirs-note" });
  await call(OP_TOKEN, "PATCH", `/v1/work/${b}`, { note: "theirs-note" });
  const replay = (key: string, method: string, path: string, body: unknown, ifMatch?: string) =>
    call(W, method, path, body, { "Idempotency-Key": key, "Wolfpack-Replay": "1", ...(ifMatch ? { "If-Match": ifMatch } : {}) });
  const cards = async () => ((await (await call(OP_TOKEN, "GET", "/v1/work/requests?status=pending")).json()) as { requests: Card[] }).requests;
  /** How many times a Record line with this text is on the item. */
  const noteCount = async (id: string, text: string) => {
    const rec = await (await call(OP_TOKEN, "GET", `/v1/work/${id}/record`)).text();
    return rec.split(text).length - 1;
  };
  return { call, W, a, b, stale, staleB, replay, cards, noteCount, etagOf };
}

describe("replayed stale writes on /v1/work", () => {
  it("a single PATCH files one F1c card carrying both versions, applies nothing, and a resend reuses the card", async () => {
    const r = await rig();
    const first = await r.replay("k1", "PATCH", `/v1/work/${r.a}`, { note: "mine-note" }, r.stale);
    expect(first.status).toBe(409);
    const body = (await first.json()) as { code: string; details: { requestId: string; status: string } };
    expect(body).toMatchObject({ error: { code: "conflict", details: { status: "pending" } } });
    const again = (await (await r.replay("k1", "PATCH", `/v1/work/${r.a}`, { note: "mine-note" }, r.stale)).json()) as typeof body;
    expect(again.error.details.requestId).toBe(body.error.details.requestId);
    const cards = await r.cards();
    expect(cards).toHaveLength(1);
    const cur = await r.etagOf(r.a);
    const card = cards[0]!.conflict!.card;
    expect(card).toMatchObject({
      kind: "conflict",
      outboxId: "k1",
      outboxType: "work",
      itemId: r.a,
      queued: { method: "PATCH", path: `/v1/work/${r.a}`, body: { note: "mine-note" } },
      resolutions: ["reapply", "discard"],
    });
    expect(card.expectedRevision).toBe(Number(r.stale.split(".")[1]));
    expect(card.currentRevision).toBe(Number(cur.split(".")[1]));
    expect(card.current).toMatchObject({ id: r.a });
    expect(await r.noteCount(r.a, "mine-note")).toBe(0);
  });

  it("approve reapplies the queued write once; a later replay gets the stored answer", async () => {
    const r = await rig();
    const id = (
      (await (await r.replay("k2", "PATCH", `/v1/work/${r.a}`, { note: "mine-note" }, r.stale)).json()) as { error: { details: { requestId: string } } }
    ).error.details.requestId;
    expect((await r.call(OP_TOKEN, "POST", `/v1/work/requests/${id}/approve`)).status).toBe(200);
    expect(await r.noteCount(r.a, "mine-note")).toBe(1);
    expect((await r.replay("k2", "PATCH", `/v1/work/${r.a}`, { note: "mine-note" }, r.stale)).status).toBe(200);
    expect(await r.noteCount(r.a, "mine-note")).toBe(1);
  });

  it("reject discards: the replay gets a terminal rejected 409 and the item is unchanged", async () => {
    const r = await rig();
    const id = (
      (await (await r.replay("k3", "PATCH", `/v1/work/${r.a}`, { note: "mine-note" }, r.stale)).json()) as { error: { details: { requestId: string } } }
    ).error.details.requestId;
    expect((await r.call(OP_TOKEN, "POST", `/v1/work/requests/${id}/reject`)).status).toBe(200);
    const res = await r.replay("k3", "PATCH", `/v1/work/${r.a}`, { note: "mine-note" }, r.stale);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { details: { requestId: id, status: "rejected" } } });
    expect(await r.noteCount(r.a, "mine-note")).toBe(0);
  });

  it("approving a card whose queued write now fails leaves no 'Approved' line in the Record", async () => {
    const r = await rig();
    const card = (
      (await (await r.replay("k-fail", "PATCH", `/v1/work/${r.a}`, { moveTo: "work-wolfpack-Zzzzzzz" }, r.stale)).json()) as {
        error: { details: { requestId: string } };
      }
    ).error.details.requestId;
    const approve = await r.call(OP_TOKEN, "POST", `/v1/work/requests/${card}/approve`);
    expect(approve.status).toBeGreaterThanOrEqual(200);
    expect(await r.noteCount(r.a, "Approved by")).toBe(0);
  });

  it("a batch with a stale op files one card for the first failing op only, and applies nothing", async () => {
    const r = await rig();
    const okEtag = await r.etagOf(r.a);
    const res = await r.replay("k4", "PATCH", "/v1/work", {
      ops: [
        { id: r.a, if_match: okEtag, note: "fine-note" },
        { id: r.b, if_match: r.staleB, note: "stale-note" },
      ],
    });
    expect(res.status).toBe(409);
    const cards = await r.cards();
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      workId: r.b,
      conflict: { card: { itemId: r.b, outboxId: "k4", queued: { method: "PATCH", path: `/v1/work/${r.b}`, body: { note: "stale-note" } } } },
    });
    expect(await r.noteCount(r.a, "fine-note")).toBe(0);
  });

  it("a stale Record append files a card whose approve appends the lines", async () => {
    const r = await rig();
    const body = { lines: [{ at: "2026-12-01T10:00:00.000Z", src: "ranger", kind: "change", text: "rec-line", ids: ["rl1"] }] };
    const res = await r.replay("k5", "POST", `/v1/work/${r.a}/record`, body, r.stale);
    expect(res.status).toBe(409);
    const cards = await r.cards();
    expect(cards[0]!.conflict!.card.outboxType).toBe("record");
    expect((await r.call(OP_TOKEN, "POST", `/v1/work/requests/${cards[0]!.id}/approve`)).status).toBe(200);
    expect(await r.noteCount(r.a, "rec-line")).toBe(1);
  });

  it("a live (non-replay) stale write stays a plain 412 with no card", async () => {
    const r = await rig();
    const res = await r.call(r.W, "PATCH", `/v1/work/${r.a}`, { note: "live" }, { "Idempotency-Key": "k6", "If-Match": r.stale });
    expect(res.status).toBe(412);
    expect(await r.cards()).toHaveLength(0);
  });
});

describe("stored conflict cards", () => {
  it("a pending card stored in the legacy shape is listed in the F1c shape and is still decidable", async () => {
    let id = "";
    const r = await rig((dataDir, tasks) => {
      id = tasks[0]!;
      mkdirSync(join(dataDir, "link"), { recursive: true });
      const legacy = {
        id: "req-legacy1",
        workId: id,
        kind: "conflict",
        requestedBy: { wolf: "alpha" },
        requestedAt: "2026-11-20T10:00:00.000Z",
        preview: null,
        target: null,
        status: "pending",
        conflict: {
          theirs: { etag: "0badc0de.4", revision: 4, item: { id }, body: null },
          mine: { method: "PATCH", path: `/v1/work/${id}`, body: { note: "legacy-note" }, ifMatch: "0badc0de.2" },
          idempotencyKey: "kold",
          scope: '["wolf","alpha","kold"]',
          hash: "h1",
        },
      };
      writeFileSync(join(dataDir, "link", "work-approvals.json"), JSON.stringify({ requests: [legacy] }));
    });
    const [card] = await r.cards();
    expect(card!.conflict).toMatchObject({
      currentEtag: "0badc0de.4",
      queuedIfMatch: "0badc0de.2",
      card: {
        kind: "conflict",
        outboxId: "kold",
        outboxType: "work",
        itemId: id,
        expectedRevision: 2,
        currentRevision: 4,
        machine: "alpha",
        queued: { method: "PATCH", body: { note: "legacy-note" } },
        resolutions: ["reapply", "discard"],
      },
    });
    expect((await r.call(OP_TOKEN, "POST", "/v1/work/requests/req-legacy1/approve")).status).toBe(200);
    expect(await r.noteCount(id, "legacy-note")).toBe(1);
  });
});
