import { describe, expect, it } from "vitest";
import { childTools } from "./child-plan.js";

describe("the tools a subagent gets", () => {
  it("never include message_wolf, even when its profile names it", () => {
    const profile = { name: "x", tools: "read, message_wolf" } as Parameters<typeof childTools>[0];
    expect(childTools(profile, ["read", "message_wolf", "ask"]).tools).toEqual(["ask", "read"]);
  });

  it("never include thread_open, even when its profile names it", () => {
    const profile = { name: "x", tools: "read, thread_open" } as Parameters<typeof childTools>[0];
    expect(childTools(profile, ["read", "thread_open", "ask"]).tools).toEqual(["ask", "read"]);
  });
});
