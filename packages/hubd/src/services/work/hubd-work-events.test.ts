/** F7-7: the hub emits one typed v1 work.* / request.* event per change, from the real write paths, scope-filtered. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHubServer, type HubServer } from "../../server.js";
import { OP, OP_TOKEN, seedTokens, workerTokenFor } from "../../testing/tokens.js";
import { packSeeder } from "../../testing/pack-seed.js";

const tmp: string[] = [];
const servers: HubServer[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

type Ev = { type: string; workspace?: string; actor: { kind: string; id: string }; data: Record<string, unknown> };
async function rig() {
  const dataDir = mkdtempSync(join(tmpdir(), "hubd-wevents-"));
  tmp.push(dataDir);
  seedTokens(dataDir, ["hA"]);
  const hub = await createHubServer({ dataDir });
  servers.push(hub);
  const seed = packSeeder(hub.url, OP);
  await seed.workspace("personal");
  await seed.machine("hA");
  await seed.wolf("wa", { host: "hA", domains: ["personal"] });
  await seed.wolf("wb", { host: "hA", domains: ["personal"] });
  const W = workerTokenFor("hA");
  const api = (key: string, method: string, path: string, body?: unknown) =>
    fetch(hub.url + path, {
      method,
      headers: { Authorization: `Bearer ${key}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  /** The typed envelopes (frames with an `actor`) seen on the stream while `trigger` runs. Legacy frames are skipped. */
  async function typed(trigger: () => Promise<unknown>, key = OP_TOKEN, query = "", want = 1): Promise<Ev[]> {
    const ac = new AbortController();
    const res = await fetch(hub.url + "/v1/events" + query, { headers: { Authorization: `Bearer ${key}` }, signal: ac.signal });
    const reader = res.body!.getReader();
    await trigger();
    const dec = new TextDecoder();
    let buf = "";
    const parse = () =>
      [...buf.matchAll(/^data: (.*)$/gm)].map((m) => JSON.parse(m[1]!)).filter((e) => e && e.actor && /^(work|request)\./.test(e.type)) as Ev[];
    // Wait for the expected number of typed frames (not a fixed time), then a short quiet window to catch an extra one.
    const deadline = Date.now() + 5000;
    try {
      while (Date.now() < deadline) {
        const quiet = parse().length >= want ? 150 : 400;
        const got = await Promise.race([reader.read(), new Promise<{ done: true; value?: undefined }>((ok) => setTimeout(() => ok({ done: true }), quiet))]);
        if (got.done) {
          if (parse().length >= want) break;
          continue;
        }
        buf += dec.decode(got.value, { stream: true });
      }
    } finally {
      ac.abort();
    }
    return parse();
  }
  const create = async () =>
    ((await (await api(OP_TOKEN, "POST", "/v1/work", { kind: "feature", domain: "personal", title: "F", assignee: "wa", body: "x" })).json()) as { id: string })
      .id;
  return { hub, api, W, typed, create };
}
const dataOf = (evs: Ev[], type: string) => evs.filter((e) => e.type === type).map((e) => e.data);

describe("typed work and request events (F7-7)", () => {
  it("create, field patch, stage, assign, record append, archive and delete each emit exactly one typed event with the schema payload", async () => {
    const r = await rig();
    let id = "";
    const created = await r.typed(async () => {
      id = await r.create();
    });
    expect(created.map((e) => e.type)).toEqual(["work.created"]);
    expect(created[0]).toMatchObject({ workspace: "personal", actor: { kind: "owner" }, data: { itemId: id, revision: "1" } });

    const retitled = await r.typed(() => r.api(OP_TOKEN, "PATCH", `/v1/work/${id}`, { title: "G" }));
    expect(retitled.map((e) => e.type)).toEqual(["work.updated"]);
    expect(retitled[0]!.data).toEqual({ itemId: id, revision: "2" });

    const staged = await r.typed(() => r.api(OP_TOKEN, "PATCH", `/v1/work/${id}`, { stage: "approved" }));
    expect(staged.map((e) => e.type)).toEqual(["work.stage-changed"]);
    expect(staged[0]!.data).toEqual({ itemId: id, from: expect.any(String), to: "approved" });
    expect((staged[0]!.data as { from: string }).from).not.toBe("approved");

    const assigned = await r.typed(() => r.api(OP_TOKEN, "PATCH", `/v1/work/${id}`, { assignee: "wb" }));
    expect(assigned.map((e) => e.type)).toEqual(["work.assigned"]);
    expect(assigned[0]!.data).toEqual({ itemId: id, assignee: "wb" });

    const recorded = await r.typed(() =>
      r.api(OP_TOKEN, "POST", `/v1/work/${id}/record`, { lines: [{ at: "2026-12-03T10:00:00Z", src: "note", kind: "finding", text: "hello", ids: ["o1"] }] }),
    );
    expect(recorded.map((e) => e.type)).toEqual(["work.record-appended"]);
    expect(recorded[0]!.data).toMatchObject({ itemId: id, entryId: "5" }); // the revision the append produced: create, title, stage, assign, then this write

    const done = await r.typed(() => r.api(OP_TOKEN, "PATCH", `/v1/work/${id}`, { stage: "shipped" }), OP_TOKEN, "", 2);
    expect(done.map((e) => e.type)).toEqual(["work.stage-changed", "work.done"]);
    expect(done[1]!.data).toEqual({ itemId: id, stage: "shipped" });
    const stillDone = await r.typed(() => r.api(OP_TOKEN, "PATCH", `/v1/work/${id}`, { stage: "live" }));
    expect(stillDone.map((e) => e.type)).toEqual(["work.stage-changed"]); // done to done is not reaching done again

    const archived = await r.typed(() => r.api(OP_TOKEN, "PATCH", `/v1/work/${id}`, { stage: "archived" }));
    expect(archived.map((e) => e.type)).toEqual(["work.archived"]);
    expect(archived[0]!.data).toEqual({ itemId: id });

    const deleted = await r.typed(() => r.api(OP_TOKEN, "DELETE", `/v1/work/${id}`));
    expect(deleted.map((e) => e.type)).toEqual(["work.deleted"]);
    expect(deleted[0]!.data).toEqual({ itemId: id });
  });

  it("a request is announced when filed and when decided, and an approved graduate emits graduation-requested then graduated", async () => {
    const r = await rig();
    const id = await r.create();
    const preview = {
      contributions: [
        { id: "t1", title: "T", summary: "s", body: "b", initiative: false, history: [] },
        { id: "t2", title: "U", summary: "s", body: "b2", initiative: false, history: [] },
      ],
    };
    let rid = "";
    const filed = await r.typed(async () => {
      rid = ((await (await r.api(r.W, "POST", `/v1/work/${id}/requests`, { wolf: "wa", kind: "graduate", preview })).json()) as { request: { id: string } })
        .request.id;
    });
    expect(dataOf(filed, "request.created")).toEqual([{ requestId: rid, itemId: id, kind: "graduate" }]);
    expect(dataOf(filed, "work.graduation-requested")).toEqual([{ itemId: id, requestId: rid, previewId: rid }]);

    const decided = await r.typed(() => r.api(OP_TOKEN, "POST", `/v1/work/requests/${rid}/approve`));
    expect(dataOf(decided, "request.decided")).toEqual([{ requestId: rid, itemId: id, kind: "graduate", decision: "approved" }]);
    expect(dataOf(decided, "work.graduated")).toEqual([{ itemId: id, date: new Date().toISOString().slice(0, 10), contributionIds: ["t1", "t2"] }]);
  });

  it("a rejected request emits request.decided rejected, and a direct graduate emits work.graduated", async () => {
    const r = await rig();
    const id = await r.create();
    let rid = "";
    await r.api(r.W, "POST", `/v1/work/${id}/requests`, { wolf: "wa", kind: "archive" }).then(async (x) => {
      rid = ((await x.json()) as { request: { id: string } }).request.id;
    });
    const rejected = await r.typed(() => r.api(OP_TOKEN, "POST", `/v1/work/requests/${rid}/reject`));
    expect(dataOf(rejected, "request.decided")).toEqual([{ requestId: rid, itemId: id, kind: "archive", decision: "rejected" }]);

    const c = [{ id: "t9", title: "T", summary: "s", body: "b", initiative: false, history: [] }];
    const direct = await r.typed(() => r.api(OP_TOKEN, "POST", `/v1/work/${id}/graduate-direct`, { contributions: c, via: "work" }));
    expect(dataOf(direct, "work.graduated")).toEqual([{ itemId: id, date: new Date().toISOString().slice(0, 10), contributionIds: ["t9"] }]);
  });
});
