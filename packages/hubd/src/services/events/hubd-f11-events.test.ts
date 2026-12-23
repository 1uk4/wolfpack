import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contentHash } from "@wolfpack/kb-store/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createHubServer, type HubOptions, type HubServer } from "../../server.js";
import { FIXTURE_DOMAIN, seedFixture } from "../../testing/fixture.js";
import { OP, bearer, mintWorkerToken, registerWolfOnHost, seedTokens } from "../../testing/tokens.js";

const tmp: string[] = [];
const servers: HubServer[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

async function fresh(extra: Partial<HubOptions> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "hubd-f11-events-"));
  tmp.push(dir);
  seedFixture(dir);
  seedTokens(dir);
  const h = await createHubServer({ dataDir: dir, ...extra });
  servers.push(h);
  const w1 = await registerWolfOnHost(h, OP, "w1", "h1");
  return { dir, h, w1 };
}
/** Open /v1/events; `frames` collects every data frame as it arrives. */
async function open(h: HubServer, headers: Record<string, string>) {
  const ctl = new AbortController();
  const res = await fetch(h.url + "/v1/events", { headers, signal: ctl.signal });
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  const frames: any[] = [];
  let buf = "";
  void (async () => {
    try {
      for (;;) {
        const r = await reader.read();
        if (r.done) return;
        buf += dec.decode(r.value, { stream: true });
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
  return { frames, close: () => ctl.abort() };
}
/** A real KB commit (the path that emits kb.changed and graph.changed). */
const commit = (h: HubServer, id: string) => {
  const content = `---\nid: ${id}\ntitle: "T"\ndomain: ${FIXTURE_DOMAIN}\n---\n\n# T\n\nBody.\n`;
  return h.commitKb(
    { id: "operator", kind: "operator" } as never,
    { changes: [{ op: "create", domain: FIXTURE_DOMAIN, path: `entries/${id}.md`, content, contentHash: contentHash(content), prevHash: null }] } as never,
  );
};
const settle = (ms = 150) => new Promise((r) => setTimeout(r, ms));
const ev = (id: string, verb: string) => ({ v: 1, id, pack: "", ts: 1_700_000_000_000, ttlMs: 60_000, actor: { kind: "wolf", wolf: "w1" }, verb });
const post = (h: HubServer, headers: Record<string, string>, events: unknown[]) =>
  fetch(h.url + "/v1/activity", { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ v: 1, events }) });

describe("hubd F11 events on /v1/events", () => {
  it("emits one activity.recorded per stored record and none for a replayed id", async () => {
    const { h, w1 } = await fresh();
    const s = await open(h, OP);
    await post(h, w1, [ev("e1", "shipped")]);
    await post(h, w1, [ev("e1", "shipped")]);
    await settle();
    const got = s.frames.filter((f) => f.type === "activity.recorded");
    s.close();
    expect(got.map((f) => f.data)).toEqual([{ recordId: "e1", verb: "shipped" }]);
  });

  it("emits thread.child-updated on the parent thread when a subagent is spawned and when it finishes", async () => {
    const { h, w1 } = await fresh();
    const s = await open(h, OP);
    const child = (id: string, verb: string) => ({
      ...ev(id, verb),
      actor: { kind: "subagent", wolf: "w1", threadId: "child-1", subagent: "scout", parentThreadId: "parent-1" },
      target: { kind: "thread", id: "parent-1" },
    });
    await post(h, w1, [child("c1", "subagent-spawned"), child("c2", "subagent-finished"), child("c3", "subagent-resumed")]);
    await settle();
    const got = s.frames.filter((f) => f.type === "thread.child-updated");
    s.close();
    expect(got.map((f) => f.data)).toEqual([
      { threadId: "parent-1", childId: "child-1", change: "spawned" },
      { threadId: "parent-1", childId: "child-1", change: "finished" },
      { threadId: "parent-1", childId: "child-1", change: "spawned" },
    ]);
  });

  it("emits one thread.changed per thread for a burst of thread activity", async () => {
    const { h, w1 } = await fresh({ threadChangedCoalesceMs: 30 });
    const s = await open(h, OP);
    const t = (id: string, verb: string, threadId: string) => ({ ...ev(id, verb), actor: { kind: "wolf", wolf: "w1", threadId } });
    await post(h, w1, [t("t1", "thread-active", "th-1"), t("t2", "thread-active", "th-1"), t("t3", "thread-idle", "th-1"), t("t4", "needs-you", "th-2")]);
    await settle();
    const got = s.frames.filter((f) => f.type === "thread.changed").map((f) => f.data);
    s.close();
    expect(got).toEqual([
      { wolf: "w1", threadId: "th-1", kind: "status" },
      { wolf: "w1", threadId: "th-2", kind: "status" },
    ]);
  });

  it("drops a domain a worker's host does not subscribe to, in the stored row and in activity.recorded", async () => {
    const { dir, h, w1 } = await fresh();
    const s = await open(h, OP);
    await post(h, w1, [
      { ...ev("f1", "shipped"), domain: "secret", target: { kind: "work-item", id: "work-secret-Abc1234", domain: "secret" } },
      { ...ev("f2", "shipped"), domain: "wolfpack" },
    ]);
    await settle();
    const got = s.frames.filter((f) => f.type === "activity.recorded").map((f) => f.data);
    s.close();
    expect(got).toEqual([
      { recordId: "f1", verb: "shipped" },
      { recordId: "f2", verb: "shipped", workspace: "wolfpack" },
    ]);
    const rows = readFileSync(
      join(
        dir,
        "ledger",
        readdirSync(join(dir, "ledger")).find((n) => n.startsWith("activity-"))!,
      ),
      "utf8",
    )
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    expect(rows.map((r) => [r.id, r.domain, r.target?.domain])).toEqual([
      ["f1", undefined, undefined],
      ["f2", "wolfpack", undefined],
    ]);
  });

  it("emits graph.changed for a KB commit with the kb kinds and coalesces a burst", async () => {
    const { h } = await fresh({ graphEventCoalesceMs: 400 });
    const s = await open(h, OP);
    await commit(h, "kb-wolfpack-000000a");
    await commit(h, "kb-wolfpack-000000b");
    await commit(h, "kb-wolfpack-000000c");
    await settle(100);
    expect(s.frames.filter((f) => f.type === "graph.changed" && f.data.kinds.includes("kb-domain")).map((f) => f.data.kinds)).toEqual([
      ["kb-domain", "kb-entry"],
    ]);
    await settle(500); // the burst's trailing change flushes once the window ends
    // The setup's registry writes leave their own trailing change (machine/wolf/workspace); each kind now flushes on its own window.
    const all = s.frames.filter((f) => f.type === "graph.changed" && f.data.kinds.includes("kb-domain"));
    s.close();
    expect(all).toHaveLength(2);
    expect(typeof all[1].data.revision).toBe("number");
  });

  it("emits one graph.changed with the work-item kind for a burst of work writes", async () => {
    const { h } = await fresh({ graphEventCoalesceMs: 400 });
    await settle(450); // let the setup's registry changes flush
    const s = await open(h, OP);
    const make = (title: string) =>
      fetch(h.url + "/v1/work", {
        method: "POST",
        headers: { ...OP, "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "feature", domain: FIXTURE_DOMAIN, title, assignee: "howler", body: "x" }),
      });
    expect((await make("A")).status).toBe(201);
    expect((await make("B")).status).toBe(201);
    expect((await make("C")).status).toBe(201);
    await settle(100);
    expect(s.frames.filter((f) => f.type === "graph.changed").map((f) => f.data.kinds)).toEqual([["work-item"]]);
    await settle(500); // the burst's trailing change
    const all = s.frames.filter((f) => f.type === "graph.changed").map((f) => f.data.kinds);
    s.close();
    expect(all).toEqual([["work-item"], ["work-item"]]);
  });

  it("never sends activity.recorded or graph.changed to a wolf-scope token", async () => {
    const { dir, h, w1 } = await fresh();
    const s = await open(h, bearer(mintWorkerToken(dir, "h1")));
    await post(h, w1, [ev("e9", "shipped")]);
    await commit(h, "kb-wolfpack-000000a");
    await settle();
    const types = s.frames.map((f) => f.type);
    s.close();
    expect(types).toContain("kb.changed");
    expect(types).not.toContain("activity.recorded");
    expect(types).not.toContain("graph.changed");
  });
});
