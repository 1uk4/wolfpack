/** The hub needs to know which wolf of a multi-wolf host is writing: every request carries X-Wolf, and a move reports the hub's handoff. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { runInTurnContext } from "@wolfpack/memory";
import { WorkClient, overrideNote } from "./work-client.js";

afterEach(() => vi.unstubAllGlobals());

describe("overrideNote", () => {
  it("notes only a real override of an asked assignee", () => {
    expect(overrideNote(undefined, "alpha", "howler", "alpha")).toBe("");
    expect(overrideNote("alpha", "alpha", "howler")).toBe(""); // loose item, got what was asked
    expect(overrideNote("howler", "alpha", "howler", "alpha")).toBe(""); // the hub's \"now assigned to\" already said it
    expect(overrideNote("sam", "alpha", "howler", "alpha")).toBe("; the feature's assignee alpha applies, not sam");
  });
});

describe("WorkClient turn context", () => {
  it("a write made inside a turn carries the thread and subagent headers; outside a turn it carries none", async () => {
    const seen: Record<string, string>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_u: string, init: { headers: Record<string, string> }) => {
        seen.push(init.headers);
        return new Response(JSON.stringify({ item: { id: "work-d-abcd", title: "t", kind: "task", stage: "idea", domain: "d" } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );
    const c = new WorkClient("http://hub", "tok", undefined, undefined, "alpha");
    await c.get("work-d-abcd");
    await runInTurnContext({ threadId: "th-7", subagent: "scout" }, () => c.moveReport("work-d-abcd", "work-d-feat"));
    expect(seen[0]).not.toHaveProperty("x-wolfpack-thread-id");
    expect(seen[1]).toMatchObject({ "X-Wolf": "alpha", "x-wolfpack-thread-id": "th-7", "x-wolfpack-subagent": "scout" });
  });
});

describe("WorkClient transport", () => {
  it("a note is a Record line posted under the wolf's Bearer token, never as X-API-Key", async () => {
    const seen: { path: string; method: string; headers: Record<string, string>; body: any }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (u: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
        seen.push({ path: new URL(u).pathname, method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined });
        const item = { id: "work-d-abcd", title: "t", kind: "task", stage: "idea", domain: "d", dependsOn: [] };
        return new Response(JSON.stringify(init.method === "POST" ? { ok: true, etag: "1.2", added: 1 } : { item }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );
    await new WorkClient("http://hub", "tok", undefined, undefined, "alpha").note("work-d-abcd", "shipped the parser");
    const post = seen.find((r) => r.method === "POST")!;
    expect(post.path).toBe("/v1/work/work-d-abcd/record");
    expect(post.body.lines).toMatchObject([{ src: "alpha", kind: "change", text: "shipped the parser" }]);
    for (const r of seen) {
      expect(r.headers.Authorization).toBe("Bearer tok");
      expect(Object.keys(r.headers).map((k) => k.toLowerCase())).not.toContain("x-api-key");
    }
  });
});

describe("WorkClient with a per-wolf token", () => {
  it("sends Bearer and no X-Wolf or X-API-Key, also after withTimeout", async () => {
    const seen: Record<string, string>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_u: string, init: { headers: Record<string, string> }) => {
        seen.push(init.headers);
        return new Response(JSON.stringify({ item: { id: "work-d-abcd", title: "t", kind: "task", stage: "idea", domain: "d" } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );
    vi.stubEnv("WOLF_NAME", "alpha");
    const c = new WorkClient("http://hub", "own-tok", undefined, undefined, null);
    await c.get("work-d-abcd");
    await c.withTimeout(5000).get("work-d-abcd");
    expect(seen).toHaveLength(2);
    for (const h of seen) {
      expect(h.Authorization).toBe("Bearer own-tok");
      expect(Object.keys(h).map((k) => k.toLowerCase())).not.toContain("x-wolf");
      expect(Object.keys(h).map((k) => k.toLowerCase())).not.toContain("x-api-key");
    }
    vi.unstubAllEnvs();
  });
});

describe("WorkClient filing a request", () => {
  const bodies = () => {
    const sent: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_u: string, init: { body: string }) => {
        sent.push(JSON.parse(init.body));
        return new Response(
          JSON.stringify({
            request: {
              id: "rq1",
              workId: "work-d-abcd",
              kind: "archive",
              requestedBy: { wolf: "alpha" },
              requestedAt: "2026-12-01T10:00:00Z",
              preview: null,
              target: null,
              status: "pending",
            },
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        );
      }),
    );
    return sent;
  };
  it("names the wolf in the body on the shared token and omits it with a per-wolf token", async () => {
    const sent = bodies();
    await new WorkClient("http://hub", "shared", undefined, undefined, "alpha").fileRequest("work-d-abcd", { kind: "archive" });
    await new WorkClient("http://hub", "own-tok", undefined, undefined, null).fileRequest("work-d-abcd", { kind: "archive" });
    expect(sent).toEqual([{ kind: "archive", wolf: "alpha" }, { kind: "archive" }]);
  });
});

describe("WorkClient acting wolf", () => {
  it("sends X-Wolf on reads and writes, and surfaces the handoff of a move", async () => {
    const seen: Record<string, string>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_u: string, init: { headers: Record<string, string> }) => {
        seen.push(init.headers);
        return new Response(
          JSON.stringify({
            item: { id: "work-d-abcd", title: "t", kind: "task", stage: "idea", domain: "d" },
            reassigned: [{ id: "work-d-abcd", from: "alpha", to: "my-host-2" }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }),
    );
    const c = new WorkClient("http://hub", "tok", undefined, undefined, "alpha");
    await c.get("work-d-abcd");
    const moved = await c.moveReport("work-d-abcd", "work-d-feat");
    expect(seen.map((h) => h["X-Wolf"])).toEqual(["alpha", "alpha"]);
    expect(moved.reassigned).toEqual([{ id: "work-d-abcd", from: "alpha", to: "my-host-2" }]);
  });
});
