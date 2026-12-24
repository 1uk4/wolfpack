/** Owner approvals (work-approvals.ts): a worker token files a request; only a non-worker token decides it. */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHubServer as createRaw, type HubServer } from "../../server.js";
import { setWorkStoreProbe } from "./work-store-probe.js";
import { OP, OP_TOKEN, seedTokens, workerTokenFor } from "../../testing/tokens.js";
import { packSeeder } from "../../testing/pack-seed.js";

const tmp: string[] = [];
const servers: HubServer[] = [];
const restores: Array<() => void> = [];
afterEach(async () => {
  while (restores.length) restores.pop()!();
  while (servers.length) await servers.pop()!.close();
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

const startHub = async (dataDir: string) => {
  const hub = await createRaw({ dataDir, graphEventCoalesceMs: 0 });
  servers.push(hub);
  return hub;
};
async function rig() {
  const dataDir = mkdtempSync(join(tmpdir(), "hubd-appr-"));
  tmp.push(dataDir);
  seedTokens(dataDir, ["hA"]);
  const hub = await startHub(dataDir);
  const seed = packSeeder(hub.url, OP);
  await seed.workspace("personal");
  await seed.machine("hA");
  await seed.wolf("wa", { host: "hA", domains: ["personal"] });
  await seed.wolf("wb", { host: "hA", domains: ["personal"] });
  const W = workerTokenFor("hA");
  const api = (key: string, method: string, path: string, body?: unknown) =>
    fetch(`${hub.url}${path}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  const work = (key: string, method: string, path: string, body?: unknown) =>
    fetch(`${hub.url}/v1/work${path}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, "X-Wolf": "wa", ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  const id = (
    (await (await work(OP_TOKEN, "POST", "", { kind: "feature", domain: "personal", title: "F", assignee: "wa", body: "x" })).json()) as {
      item: { id: string };
    }
  ).item.id;
  const record = async () => (await (await api(OP_TOKEN, "GET", `/v1/work/${id}/record`)).json()) as { record?: string; body?: string };
  const item = async () => ((await (await work(OP_TOKEN, "GET", `/${id}`)).json()) as { item: { stage: string; assignee: string; graduated?: string } }).item;
  const file = (body: unknown) => api(W, "POST", `/v1/work/${id}/requests`, { wolf: "wa", ...(body as object) });
  return { dataDir, hub, api, work, W, id, record, item, file };
}
type Req = { request: { id: string; status: string; kind: string; requestedBy: { wolf: string } } };
const preview = {
  contributions: [
    { id: "t1", title: "T", summary: "s", body: "Body one", initiative: false, history: [] },
    { id: "t2", title: "U", summary: "s2", body: "Body two", initiative: false, history: [] },
  ],
};

describe("owner approvals", () => {
  it("batch decide answers per id: [ok, error, ok], one already decided, and the good two are decided", async () => {
    const r = await rig();
    const mk = async (title: string) =>
      (
        (await (await r.work(OP_TOKEN, "POST", "", { kind: "feature", domain: "personal", title, assignee: "wa", body: "x" })).json()) as {
          item: { id: string };
        }
      ).item.id;
    const ids = [r.id, await mk("G"), await mk("H")];
    const reqs: string[] = [];
    for (const id of ids) reqs.push(((await (await r.api(r.W, "POST", `/v1/work/${id}/requests`, { wolf: "wa", kind: "archive" })).json()) as Req).request.id);
    const rejected = await r.api(OP_TOKEN, "POST", `/v1/work/requests/${reqs[1]}/reject`, { reason: "not this one" });
    expect(rejected.status).toBe(200);
    expect(((await rejected.json()) as { request: { status: string; reason?: string } }).request).toMatchObject({ status: "rejected", reason: "not this one" }); // the single reject keeps its reason
    const res = await r.api(OP_TOKEN, "POST", "/v1/work/requests/decide", {
      decisions: [
        { id: reqs[0], action: "approve" },
        { id: reqs[1], action: "approve" },
        { id: reqs[2], action: "reject" },
      ],
    });
    expect(res.status).toBe(200);
    const { results } = (await res.json()) as { results: { id: string; ok: boolean; request?: { status: string } }[] };
    expect(results.map((x) => x.ok)).toEqual([true, false, true]);
    expect(results.map((x) => x.id)).toEqual(reqs);
    expect([results[0]!.request!.status, results[2]!.request!.status]).toEqual(["approved", "rejected"]);
    const list = (await (await r.api(OP_TOKEN, "GET", "/v1/work/requests?status=pending")).json()) as { requests: unknown[] };
    expect(list.requests).toHaveLength(0);
  });

  it("a batch names a repeated id once: the first decides, the repeat answers 'duplicate in batch', the rest still decide", async () => {
    const r = await rig();
    const mk = async (title: string) =>
      (
        (await (await r.work(OP_TOKEN, "POST", "", { kind: "feature", domain: "personal", title, assignee: "wa", body: "x" })).json()) as {
          item: { id: string };
        }
      ).item.id;
    const reqs: string[] = [];
    for (const id of [r.id, await mk("D")])
      reqs.push(((await (await r.api(r.W, "POST", `/v1/work/${id}/requests`, { wolf: "wa", kind: "archive" })).json()) as Req).request.id);
    const res = await r.api(OP_TOKEN, "POST", "/v1/work/requests/decide", {
      decisions: [
        { id: reqs[0], action: "approve" },
        { id: reqs[0], action: "reject" },
        { id: reqs[1], action: "reject", reason: "not now" },
      ],
    });
    const { results } = (await res.json()) as { results: { ok: boolean; error?: { message: string }; request?: { status: string; reason?: string } }[] };
    expect(results.map((x) => x.ok)).toEqual([true, false, true]);
    expect(results[0]!.request!.status).toBe("approved");
    expect(results[1]!.error!.message).toBe("duplicate in batch");
    expect(results[2]!.request).toMatchObject({ status: "rejected", reason: "not now" });
  });

  it("a wolf direct graduate, archive and reassign are refused with request_forbidden", async () => {
    const r = await rig();
    for (const [m, p, b] of [
      ["POST", `/${r.id}/graduation`, undefined],
      ["PATCH", `/${r.id}`, { stage: "archived" }],
      ["PATCH", `/${r.id}`, { assignee: "wb" }],
    ] as const) {
      const x = await r.work(r.W, m, p, b);
      expect(x.status, `${m} ${p}`).toBe(403);
      const e = ((await x.json()) as { error: { code: string; details?: { reason?: string } } }).error;
      expect(e.details?.reason ?? e.code, `${m} ${p}`).toBe(b && "assignee" in b ? "forbidden" : "request_forbidden"); // a reassign is refused by the assignee gate (the file-a-request path is /requests)
    }
    expect((await r.item()).archived).toBeUndefined();
  });

  it("files a request (201), refuses a second while pending (409 request_pending with the id), and a worker cannot decide or list", async () => {
    const r = await rig();
    const a = await r.file({ kind: "archive" });
    expect(a.status).toBe(201);
    const first = ((await a.json()) as Req).request;
    expect(first).toMatchObject({ status: "pending", kind: "archive", requestedBy: { wolf: "wa" } });
    const b = await r.file({ kind: "reassign", target: "wb" });
    expect(b.status).toBe(409);
    expect(await b.json()).toMatchObject({ error: { code: "conflict", details: { reason: "request_pending", requestId: first.id } } });
    for (const p of [`/v1/work/requests/${first.id}/approve`, `/v1/work/requests/${first.id}/reject`]) {
      const x = await r.api(r.W, "POST", p);
      expect(x.status).toBe(403);
      expect(((await x.json()) as { error: { code: string } }).error.details.reason).toBe("request_forbidden");
    }
    expect((await r.api(r.W, "GET", "/v1/work/requests")).status).toBe(403);
    expect((await r.item()).archived).toBeUndefined();
  });

  it("a wolf token can never approve or reject an assign, archive or graduate request: refused request_forbidden, still pending, nothing applied; the owner then decides", async () => {
    const r = await rig();
    const bodies = [{ kind: "reassign", target: "wb" }, { kind: "archive" }, { kind: "graduate", preview }];
    for (const body of bodies) {
      const q = ((await (await r.file(body)).json()) as Req).request;
      for (const verb of ["approve", "reject"]) {
        const x = await r.api(r.W, "POST", `/v1/work/requests/${q.id}/${verb}`);
        expect(x.status, `${body.kind} ${verb}`).toBe(403);
        expect(((await x.json()) as { error: { code: string } }).error.details.reason).toBe("request_forbidden");
      }
      const pending = ((await (await r.api(OP_TOKEN, "GET", "/v1/work/requests")).json()) as { requests: { id: string; status: string }[] }).requests;
      expect(pending).toEqual([expect.objectContaining({ id: q.id, status: "pending" })]);
      expect((await r.item()).assignee).toBe("wa");
      expect((await r.item()).archived).toBeUndefined();
      expect((await r.api(OP_TOKEN, "POST", `/v1/work/requests/${q.id}/reject`)).status).toBe(200);
    }
  });

  it("approving an archive sets the archived flag and appends one work.archived ledger event", async () => {
    const r = await rig();
    const q = ((await (await r.file({ kind: "archive" })).json()) as Req).request;
    expect((await r.api(OP_TOKEN, "POST", `/v1/work/requests/${q.id}/approve`)).status).toBe(200);
    expect((await r.item()).archived).toBe(true);
    const events = readFileSync(join(r.dataDir, "ledger", "work-events.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { type: string; id: string });
    expect(events.filter((e) => e.type === "work.archived" && e.id === r.id)).toHaveLength(1);
  });

  it("approving an archive writes the audit line to the Record before archiving, and marks the request approved", async () => {
    const r = await rig();
    const q = ((await (await r.file({ kind: "archive" })).json()) as Req).request;
    const ok = await r.api(OP_TOKEN, "POST", `/v1/work/requests/${q.id}/approve`);
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as Req).request).toMatchObject({ status: "approved", decidedBy: { device: "tok-test-operator" } });
    expect((await r.item()).archived).toBe(true);
    const rec = JSON.stringify(await r.record());
    expect(rec).toContain("Approved by");
    expect(rec).toContain("on device tok-test-operator");
    expect(rec).toContain("archived");
    expect(((await (await r.api(OP_TOKEN, "GET", "/v1/work/requests")).json()) as { requests: unknown[] }).requests).toEqual([]); // no longer pending
  });

  it("approving a graduate or archive still succeeds when the item's Record is already at its cap", async () => {
    for (const kind of ["graduate", "archive"] as const) {
      const r = await rig();
      let full = false; // (the hub folds at the cap, so "full" is the first fold: an Earlier line in the Record)
      for (let i = 0; i < 60 && !full; i++) {
        const res = await r.work(OP_TOKEN, "PATCH", `/${r.id}`, {
          op: "recordAppend",
          lines: [{ at: "2026-11-01T10:00:00Z", src: "wa", kind: "finding", text: `filler ${i} ${"x".repeat(200)}`, ids: [`f${i}`] }],
        });
        if (res.status !== 200) throw new Error(`append ${res.status} ${await res.text()}`);
        full = JSON.stringify(await r.record()).includes("Earlier:");
      }
      expect(full).toBe(true);
      const q = ((await (await r.file({ kind, ...(kind === "graduate" ? { preview } : {}) })).json()) as Req).request;
      expect((await r.api(OP_TOKEN, "POST", `/v1/work/requests/${q.id}/approve`)).status).toBe(200);
      expect(kind === "graduate" ? (await r.item()).graduated : (await r.item()).stage).toBeTruthy();
    }
  });

  it("approving a graduate sends the stored preview set and graduates; approving a reassign assigns", async () => {
    const r = await rig();
    const q = ((await (await r.file({ kind: "graduate", preview })).json()) as Req).request;
    expect((await r.api(OP_TOKEN, "POST", `/v1/work/requests/${q.id}/approve`)).status).toBe(200);
    expect((await r.item()).graduated).toBeTruthy();
    expect(JSON.stringify(await r.record())).toContain("sent: 2 contributions");
    const inbox = join(r.dataDir, "kb", "ops", "contributions", "wa");
    const sent = existsSync(inbox) ? readdirSync(inbox).filter((f) => !f.startsWith(".")) : [];
    expect(sent.length).toBe(2);
  });

  const direct = (r: Awaited<ReturnType<typeof rig>>, key: string, body: unknown) => r.api(key, "POST", `/v1/work/${r.id}/graduate-direct`, body);
  const sentCount = (r: Awaited<ReturnType<typeof rig>>) => {
    const inbox = join(r.dataDir, "kb", "ops", "contributions", "wa");
    return existsSync(inbox) ? readdirSync(inbox).filter((f) => !f.startsWith(".")).length : 0;
  };
  /** Every event frame seen on the hub stream while `trigger` runs (and for a moment after). */
  async function eventsDuring(
    r: Awaited<ReturnType<typeof rig>>,
    trigger: () => Promise<unknown>,
    key: string = OP_TOKEN,
  ): Promise<Array<Record<string, unknown>>> {
    const ac = new AbortController();
    const res = await fetch(`${r.hub.url}/v1/events`, { headers: { Accept: "text/event-stream", Authorization: `Bearer ${key}` }, signal: ac.signal });
    const reader = res.body!.getReader();
    await trigger();
    const dec = new TextDecoder();
    let buf = "";
    const deadline = Date.now() + 1500;
    try {
      while (Date.now() < deadline) {
        const got = await Promise.race([reader.read(), new Promise<{ done: true; value?: undefined }>((ok) => setTimeout(() => ok({ done: true }), 400))]);
        if (got.done) break;
        buf += dec.decode(got.value, { stream: true });
      }
    } finally {
      ac.abort();
    }
    return [...buf.matchAll(/^data: (.*)$/gm)].map((m) => JSON.parse(m[1]!) as Record<string, unknown>);
  }

  it("direct graduate refuses a worker token with request_forbidden and sends nothing", async () => {
    const r = await rig();
    const w = await direct(r, r.W, { contributions: preview.contributions, via: "work" });
    expect(w.status).toBe(403);
    expect(((await w.json()) as any).error).toMatchObject({
      code: "forbidden",
      message: "only the owner can graduate a work item directly",
      details: { reason: "request_forbidden" },
    });
    expect(sentCount(r)).toBe(0);
    expect((await r.item()).graduated).toBeFalsy();
  });

  it("direct graduate refuses an empty set and a via outside card/work/graph", async () => {
    const r = await rig();
    expect((await direct(r, OP_TOKEN, { contributions: [], via: "work" })).status).toBe(400);
    expect((await direct(r, OP_TOKEN, { contributions: preview.contributions, via: "somewhere" })).status).toBe(400);
    expect((await r.item()).graduated).toBeFalsy();
    expect(sentCount(r)).toBe(0);
  });

  it("direct graduate: a double submit is rejected as already graduated and sends nothing more", async () => {
    const r = await rig();
    const body = { contributions: preview.contributions, via: "work" };
    expect((await direct(r, OP_TOKEN, body)).status).toBe(200);
    const again = await direct(r, OP_TOKEN, body);
    expect(again.status).toBe(400);
    expect(((await again.json()) as { error: { message: string } }).error.message).toMatch(/already graduated/);
    expect(sentCount(r)).toBe(2);
  });

  it("direct graduate: the owner sends the set with no request, approval is recorded inline, the item graduates and archives", async () => {
    const r = await rig();
    const x = await direct(r, OP_TOKEN, { contributions: preview.contributions, summary: "Two entries about F.", via: "card" });
    expect(x.status).toBe(200);
    expect(await x.json()).toMatchObject({ itemId: r.id, sent: 2, archived: 1, via: "card" });
    const it = await r.item();
    expect(it.graduated).toBeTruthy();
    expect(it.archived).toBe(true);
    const rec = JSON.stringify(await r.record());
    expect(rec).toContain("Approved by");
    expect(rec).toContain("via card");
    expect(rec).toContain("Two entries about F.");
    expect(sentCount(r)).toBe(2);
    expect(((await (await r.api(OP_TOKEN, "GET", "/v1/work/requests?status=approved")).json()) as { requests: unknown[] }).requests).toEqual([]);
  });

  it("direct graduate emits a work-graduated event with item, domain and via, and no work-request-changed event", async () => {
    const r = await rig();
    const evs = await eventsDuring(r, () => direct(r, OP_TOKEN, { contributions: preview.contributions, via: "graph" }));
    expect(evs.filter((e) => e.type === "work-graduated")).toEqual([
      expect.objectContaining({ type: "work-graduated", itemId: r.id, domain: "personal", via: "graph" }),
    ]);
    expect(evs.some((e) => e.type === "work-request-changed")).toBe(false);
  });

  it("approving a graduate request emits work.graduated and graph.changed for work items", async () => {
    const r = await rig();
    const q = ((await (await r.file({ kind: "graduate", preview })).json()) as Req).request;
    const evs = await eventsDuring(r, async () => expect((await r.api(OP_TOKEN, "POST", `/v1/work/requests/${q.id}/approve`)).status).toBe(200));
    expect(evs.filter((e) => e.type === "work.graduated")).toEqual([expect.objectContaining({ data: expect.objectContaining({ itemId: r.id }) })]);
    expect(evs.filter((e) => e.type === "graph.changed").map((e) => (e.data as { kinds: string[] }).kinds)).toContainEqual(["work-item"]);
  });

  it("a direct graduate closes the item's pending graduate request as rejected (superseded) and announces it with work-request-changed", async () => {
    const r = await rig();
    const q = ((await (await r.file({ kind: "graduate", preview })).json()) as Req).request;
    const evs = await eventsDuring(r, () => direct(r, OP_TOKEN, { contributions: preview.contributions, via: "card" }));
    expect(evs.filter((e) => e.type === "work-request-changed")).toEqual([
      expect.objectContaining({ requestId: q.id, itemId: r.id, kind: "graduate", status: "rejected" }),
    ]);
    expect(((await (await r.api(OP_TOKEN, "GET", "/v1/work/requests")).json()) as { requests: unknown[] }).requests).toEqual([]);
    const got = ((await (await r.api(OP_TOKEN, "GET", `/v1/work/requests/${q.id}`)).json()) as { request: { status: string; reason?: string } }).request;
    expect(got).toMatchObject({ status: "rejected", reason: expect.stringContaining("superseded") });
  });

  it("approving a stale graduate request after a direct graduation is refused with 400 and sends nothing again", async () => {
    const r = await rig();
    const q = ((await (await r.file({ kind: "graduate", preview })).json()) as Req).request;
    // the request goes stale without the direct route's auto-close: the item is graduated and archived by other means while it is pending
    expect((await r.work(OP_TOKEN, "POST", `/${r.id}/graduate`)).status).toBe(200);
    expect((await r.work(OP_TOKEN, "PATCH", `/${r.id}`, { stage: "archived" })).status).toBe(200);
    const x = await r.api(OP_TOKEN, "POST", `/v1/work/requests/${q.id}/approve`);
    expect(x.status).toBe(400);
    expect(((await x.json()) as { error: { message: string } }).error.message).toMatch(/already graduated/);
    expect(sentCount(r)).toBe(0);
    const got = ((await (await r.api(OP_TOKEN, "GET", `/v1/work/requests/${q.id}`)).json()) as { request: { status: string } }).request;
    expect(got.status).toBe("rejected"); // not left pending or half-approved
  });

  it("the hub event stream delivers work-graduated to a worker-token subscriber (what wolfd uses)", async () => {
    const r = await rig();
    const evs = await eventsDuring(r, () => direct(r, OP_TOKEN, { contributions: preview.contributions, via: "work" }), r.W);
    expect(evs.filter((e) => e.type === "work-graduated")).toEqual([expect.objectContaining({ itemId: r.id, domain: "personal" })]);
  });

  it("approving a pending graduate request on an item that graduated but never archived resumes the archive without sending again", async () => {
    const r = await rig();
    const q = ((await (await r.file({ kind: "graduate", preview })).json()) as Req).request;
    expect((await r.work(OP_TOKEN, "POST", `/${r.id}/graduate`)).status).toBe(200);
    expect((await r.api(OP_TOKEN, "POST", `/v1/work/requests/${q.id}/approve`)).status).toBe(200);
    expect((await r.item()).archived).toBe(true);
    expect(sentCount(r)).toBe(0);
    const rec = JSON.stringify(await r.record());
    expect(rec).toContain("Archive resumed");
    expect(rec).toContain("the set was already sent");
    expect(rec).not.toContain("sent: 2 contributions");
  });

  it("direct graduate resumes the archive of an item that graduated but never archived, without sending the set again", async () => {
    const r = await rig();
    // the half-finished state: marked graduated, stage not archived (the work route marks only)
    expect((await r.work(OP_TOKEN, "POST", `/${r.id}/graduate`)).status).toBe(200);
    const before = await r.item();
    expect(before.graduated).toBeTruthy();
    expect(before.archived).toBeUndefined();
    const evs = await eventsDuring(r, async () => expect((await direct(r, OP_TOKEN, { contributions: preview.contributions, via: "work" })).status).toBe(200));
    expect((await r.item()).archived).toBe(true);
    expect(sentCount(r)).toBe(0);
    expect(evs.filter((e) => e.type === "work-graduated").length).toBe(1);
    // fully archived now: refused
    expect((await direct(r, OP_TOKEN, { contributions: preview.contributions, via: "work" })).status).toBe(400);
  });

  it("approving a graduate archives the feature and its not-yet-archived tasks, leaves archived ones, and counts them in the audit line", async () => {
    const r = await rig();
    const mk = async (stage: string) => {
      const t = (
        (await (
          await r.work(OP_TOKEN, "POST", "", {
            kind: "task",
            domain: "personal",
            title: `T-${stage}`,
            assignee: "wa",
            partOf: r.id,
            successCriteria: "ok",
            body: "x",
          })
        ).json()) as { item: { id: string } }
      ).item.id;
      expect((await r.work(OP_TOKEN, "PATCH", `/${t}`, { stage })).status).toBe(200);
      return t;
    };
    const shipped = await mk("shipped");
    const building = await mk("in_build");
    const gone = await mk("archived");
    const isArchived = async (i: string) =>
      ((await (await r.work(OP_TOKEN, "GET", `/${i}`)).json()) as { item: { archived?: boolean } }).item.archived === true;
    const q = ((await (await r.file({ kind: "graduate", preview })).json()) as Req).request;
    expect((await r.api(OP_TOKEN, "POST", `/v1/work/requests/${q.id}/approve`)).status).toBe(200);
    expect((await r.item()).graduated).toBeTruthy();
    expect((await r.item()).archived).toBe(true);
    expect(await isArchived(shipped)).toBe(true);
    expect(await isArchived(building)).toBe(true);
    expect(await isArchived(gone)).toBe(true);
    expect(JSON.stringify(await r.record())).toContain("archived 3");
  });

  it("approving a reassign changes the assignee", async () => {
    const r = await rig();
    const q = ((await (await r.file({ kind: "reassign", target: "wb" })).json()) as Req).request;
    expect((await r.api(OP_TOKEN, "POST", `/v1/work/requests/${q.id}/approve`)).status).toBe(200);
    expect((await r.item()).assignee).toBe("wb");
  });

  it("reject clears the pending request without acting, and a new one can be filed", async () => {
    const r = await rig();
    const q = ((await (await r.file({ kind: "archive" })).json()) as Req).request;
    const x = await r.api(OP_TOKEN, "POST", `/v1/work/requests/${q.id}/reject`);
    expect(((await x.json()) as Req).request.status).toBe("rejected");
    expect((await r.item()).archived).toBeUndefined();
    expect((await r.file({ kind: "archive" })).status).toBe(201);
  });

  it("a pending request survives a hub restart", async () => {
    const r = await rig();
    const q = ((await (await r.file({ kind: "archive" })).json()) as Req).request;
    await servers.pop()!.close();
    const hub2 = await startHub(r.dataDir);
    const got = await fetch(`${hub2.url}/v1/work/requests/${q.id}`, { headers: OP });
    expect(((await got.json()) as Req).request).toMatchObject({ id: q.id, status: "pending" });
  });

  it("a read-only work store refuses to file a request", async () => {
    const r = await rig();
    restores.push(
      setWorkStoreProbe(() => {
        throw Object.assign(new Error("EROFS: injected"), { code: "EROFS" });
      }),
    );
    const x = await r.file({ kind: "archive" });
    expect(x.status).toBeGreaterThanOrEqual(500);
    restores.pop()!();
    expect((await r.api(OP_TOKEN, "GET", "/v1/work/requests")).status).toBe(200);
  });
});

describe("requests whose work item is gone", () => {
  const orphan = {
    id: "req-0rphan1",
    workId: "work-personal-Gone001",
    kind: "archive",
    requestedBy: { wolf: "wa" },
    requestedAt: "2026-11-27T10:00:00.000Z",
    preview: null,
    target: null,
    status: "pending",
  };
  const plant = (dataDir: string) => {
    mkdirSync(join(dataDir, "link"), { recursive: true });
    const f = join(dataDir, "link", "work-approvals.json");
    const have = existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as { requests: unknown[] }).requests : [];
    writeFileSync(f, JSON.stringify({ requests: [...have, orphan] }));
  };
  const listAll = async (r: Awaited<ReturnType<typeof rig>>) =>
    ((await (await r.api(OP_TOKEN, "GET", "/v1/work/requests?status=rejected")).json()) as { requests: { id: string; reason?: string }[] }).requests;

  it("needs-you leaves out an approval whose item does not exist and keeps the live one", async () => {
    const r = await rig();
    const live = ((await (await r.file({ kind: "archive" })).json()) as Req).request;
    plant(r.dataDir); // hub already running: only the read-time filter can hide it
    const body = (await (await r.api(OP_TOKEN, "GET", "/v1/needs-you")).json()) as { items: { requestId?: string }[]; counts: { approval: number } };
    expect(body.items.map((i) => i.requestId)).toEqual([live.id]);
    expect(body.counts.approval).toBe(1);
  });

  it("deleting an item closes its open approval with the reason target gone", async () => {
    const r = await rig();
    const q = ((await (await r.file({ kind: "archive" })).json()) as Req).request;
    expect((await r.api(OP_TOKEN, "DELETE", `/v1/work/${r.id}`)).status).toBe(200);
    expect(await listAll(r)).toEqual([expect.objectContaining({ id: q.id, reason: expect.stringContaining("target gone") })]);
  });

  it("a hub start closes a request that was already orphaned", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "hubd-appr-"));
    tmp.push(dataDir);
    seedTokens(dataDir, ["hA"]);
    plant(dataDir);
    const hub = await startHub(dataDir);
    const res = await fetch(`${hub.url}/v1/work/requests?status=rejected`, { headers: OP });
    expect(((await res.json()) as { requests: { id: string; reason?: string }[] }).requests).toEqual([
      expect.objectContaining({ id: orphan.id, reason: expect.stringContaining("target gone") }),
    ]);
  });

  it("approving a request whose item is gone answers 404 with a clear message and closes it", async () => {
    const r = await rig();
    plant(r.dataDir);
    const x = await r.api(OP_TOKEN, "POST", `/v1/work/requests/${orphan.id}/approve`);
    expect(x.status).toBe(404);
    expect(((await x.json()) as { error: { message: string } }).error.message).toContain("target gone");
    expect((await listAll(r)).map((q) => q.id)).toEqual([orphan.id]);
  });
});
