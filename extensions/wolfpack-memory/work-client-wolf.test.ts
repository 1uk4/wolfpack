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
    vi.stubGlobal("fetch", vi.fn(async (_u: string, init: { headers: Record<string, string> }) => {
      seen.push(init.headers);
      return new Response(JSON.stringify({ item: { id: "work-d-abcd" } }), { status: 200, headers: { "Content-Type": "application/json" } });
    }));
    const c = new WorkClient("http://hub/v1/workapi", "tok", undefined, undefined, "alpha");
    await c.get("work-d-abcd");
    await runInTurnContext({ threadId: "th-7", subagent: "scout" }, () => c.moveReport("work-d-abcd", "work-d-feat"));
    expect(seen[0]).not.toHaveProperty("x-wolfpack-thread-id");
    expect(seen[1]).toMatchObject({ "X-Wolf": "alpha", "x-wolfpack-thread-id": "th-7", "x-wolfpack-subagent": "scout" });
  });
});

describe("WorkClient acting wolf", () => {
  it("sends X-Wolf on reads and writes, and surfaces the handoff of a move", async () => {
    const seen: Record<string, string>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_u: string, init: { headers: Record<string, string> }) => {
      seen.push(init.headers);
      return new Response(JSON.stringify({ item: { id: "work-d-abcd" }, reassigned: [{ id: "work-d-abcd", from: "alpha", to: "my-host-2" }] }), { status: 200, headers: { "Content-Type": "application/json" } });
    }));
    const c = new WorkClient("http://hub/v1/workapi", "tok", undefined, undefined, "alpha");
    await c.get("work-d-abcd");
    const moved = await c.moveReport("work-d-abcd", "work-d-feat");
    expect(seen.map((h) => h["X-Wolf"])).toEqual(["alpha", "alpha"]);
    expect(moved.reassigned).toEqual([{ id: "work-d-abcd", from: "alpha", to: "my-host-2" }]);
  });
});
