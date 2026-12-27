/** F7-5: PUT/DELETE /v1/work/:id/hold. Start is assignee-only: it moves a ready item to an active stage, never sets an assignee or holder. */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createWork, loadWorkState, stageWork } from "@wolfpack/kb-store/client";
import { createHubServer, type HubServer } from "../../server.js";
import { hubRoots } from "../../ports/layout.js";
import { FIXTURE_DOMAIN, seedFixture } from "../../testing/fixture.js";
import { wolfCast } from "../../testing/tokens.js";

const tmp: string[] = [];
const servers: HubServer[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "hubd-hold-"));
  tmp.push(dir);
  const seeded = seedFixture(dir);
  const roots = hubRoots(dir);
  const mk = (kind: "task" | "feature" | "idea", extra: Record<string, unknown> = {}) =>
    createWork(roots, { kind, domain: FIXTURE_DOMAIN, title: `${kind} x`, assignee: "w1", successCriteria: "ok", ...extra } as never).id as string;
  const hub = await createHubServer({ dataDir: dir });
  servers.push(hub);
  const cast = await wolfCast(hub, ["w1", "w2"], FIXTURE_DOMAIN);
  const as = (who: "w1" | "w2" | "operator") => (who === "operator" ? cast.operator : cast.wolves[who]!);
  const hold = (id: string, who: "w1" | "w2" | "operator", method = "PUT", extra: Record<string, string> = {}) =>
    fetch(`${hub.url}/v1/work/${id}/hold`, { method, headers: { ...as(who), ...extra } });
  const pending = async () =>
    (
      (await (await fetch(`${hub.url}/v1/work/requests?status=pending`, { headers: cast.operator })).json()) as {
        requests: { id: string; kind: string; workId: string; target: string | null; requestedBy: { wolf: string } }[];
      }
    ).requests;
  const etag = async (id: string) => ((await (await fetch(`${hub.url}/v1/work/${id}`, { headers: cast.operator })).json()) as { etag: string }).etag;
  return { dir, seeded, roots, mk, hub, as, hold, pending, etag };
}
const ledger = (dir: string) =>
  readFileSync(join(dir, "ledger", "work-events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as { type: string });

describe("PUT /v1/work/:id/hold", () => {
  it("starts a ready unit for its assignee: one work.staged (approved -> in_build), assignee unchanged, no holder, revision bumped", async () => {
    const s = await setup();
    const id = s.mk("task");
    stageWork(s.roots, id, "approved");
    const before = await s.etag(id);
    const res = await s.hold(id, "w1");
    expect(res.status).toBe(200);
    const lines = ledger(s.dir);
    expect(lines[lines.length - 1]!.type).toBe("work.staged");
    expect(lines.some((e) => e.type === "work.bound")).toBe(false);
    const item = loadWorkState(s.roots).get(id as never)!;
    expect(item.stage).toBe("in_build");
    expect(item.assignee).toBe("w1");
    expect(Number((await s.etag(id)).split(".")[1])).toBe(Number(before.split(".")[1]) + 1);
    const afterFirst = await s.etag(id);
    const again = await s.hold(id, "w1"); // already active: a no-op, no new revision
    expect(again.status).toBe(200);
    expect(await s.etag(id)).toBe(afterFirst);
    expect(ledger(s.dir)).toHaveLength(lines.length);
  });

  it("a wolf that is not the assignee is refused (403, details.code not_assignee), nothing moves, and an assign request is filed once", async () => {
    const s = await setup();
    const id = s.mk("task");
    stageWork(s.roots, id, "approved");
    const res = await s.hold(id, "w2");
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: { details: { code: string; requestId: string } } };
    expect(body.error.details.code).toBe("not_assignee");
    expect(loadWorkState(s.roots).get(id as never)).toMatchObject({ stage: "approved", assignee: "w1" });
    const filed = await s.pending();
    expect(filed).toHaveLength(1);
    expect(filed[0]).toMatchObject({ id: body.error.details.requestId, kind: "reassign", workId: id, target: "w2", requestedBy: { wolf: "w2" } });
    const second = (await (await s.hold(id, "w2")).json()) as { error: { details: { requestId: string } } };
    expect(second.error.details.requestId).toBe(body.error.details.requestId);
    expect(await s.pending()).toHaveLength(1);
  });

  it("the owner's own token is refused (it is not the assignee) without filing a request", async () => {
    const s = await setup();
    const other = s.mk("task");
    stageWork(s.roots, other, "approved");
    expect((await s.hold(other, "operator")).status).toBe(403);
    expect((await s.pending()).filter((r) => r.workId === other)).toHaveLength(0);
  });

  it("the reserved owner assignee is a valid assignee that no wolf can start", async () => {
    const s = await setup();
    const id = s.mk("task", { assignee: "owner" });
    stageWork(s.roots, id, "approved");
    expect(loadWorkState(s.roots).get(id as never)!.assignee).toBe("owner");
    expect((await s.hold(id, "w1")).status).toBe(403);
  });

  it("refuses a feature, an idea and an item outside the ready or active phase; an unknown id is 404", async () => {
    const s = await setup();
    expect((await s.hold(s.mk("feature"), "w1")).status).toBe(400);
    expect((await s.hold(s.mk("idea"), "w1")).status).toBe(400);
    const id = s.mk("task");
    expect((await s.hold(id, "w1")).status).toBe(422); // plan: not ready (v1 not_ready is 422)
    stageWork(s.roots, id, "approved");
    expect((await s.hold(id, "w1")).status).toBe(200);
    stageWork(s.roots, id, "shipped");
    expect((await s.hold(id, "w1")).status).toBe(422);
    expect((await s.hold("work-wolfpack-nope0000", "w1")).status).toBe(404);
  });

  it("a stale If-Match is a plain 412 live; replayed from the outbox it files a conflict card that approve applies as the start", async () => {
    const s = await setup();
    const id = s.mk("task");
    stageWork(s.roots, id, "approved");
    const stale = await s.etag(id);
    await fetch(`${s.hub.url}/v1/work/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...s.as("operator") },
      body: JSON.stringify({ title: "Renamed" }),
    });
    expect((await s.hold(id, "w1", "PUT", { "If-Match": stale })).status).toBe(412);
    expect(loadWorkState(s.roots).get(id as never)!.stage).toBe("approved");
    const replay = await s.hold(id, "w1", "PUT", { "If-Match": stale, "Idempotency-Key": "k-hold", "Wolfpack-Replay": "1" });
    expect(replay.status).toBe(409);
    const filed = (await s.pending()).filter((r) => r.kind === "conflict");
    expect(filed).toHaveLength(1);
    expect(loadWorkState(s.roots).get(id as never)!.stage).toBe("approved");
    const approve = await fetch(`${s.hub.url}/v1/work/requests/${filed[0]!.id}/approve`, { method: "POST", headers: s.as("operator") });
    expect(approve.status).toBe(200);
    expect(loadWorkState(s.roots).get(id as never)!.stage).toBe("in_build");
  });
});

describe("a replayed start the hub would refuse", () => {
  it("answers the real refusal and files no conflict card (there is no stage to queue)", async () => {
    const s = await setup();
    const id = s.mk("task"); // still in plan: not ready to start
    const stale = await s.etag(id);
    await fetch(`${s.hub.url}/v1/work/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...s.as("operator") },
      body: JSON.stringify({ title: "Renamed" }),
    });
    const replay = await s.hold(id, "w1", "PUT", { "If-Match": stale, "Idempotency-Key": "k-refused", "Wolfpack-Replay": "1" });
    expect(replay.status).toBeGreaterThanOrEqual(400);
    expect(((await replay.json()) as { error: { code: string } }).error.code).not.toBe("conflict");
    expect((await s.pending()).filter((r) => r.kind === "conflict")).toHaveLength(0);
  });
});

describe("DELETE /v1/work/:id/hold", () => {
  it("release is assignee-only and changes nothing (nothing is held); another wolf is refused", async () => {
    const s = await setup();
    const id = s.mk("task");
    stageWork(s.roots, id, "approved");
    await s.hold(id, "w1");
    const before = await s.etag(id);
    expect((await s.hold(id, "w1", "DELETE")).status).toBe(200);
    expect(await s.etag(id)).toBe(before);
    expect((await s.hold(id, "w2", "DELETE")).status).toBe(403);
    expect(loadWorkState(s.roots).get(id as never)!.stage).toBe("in_build");
  });
});
