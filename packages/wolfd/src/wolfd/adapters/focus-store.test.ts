/** The den-less FocusStore: reads answer null and writes do nothing (callers need no den guard). */
import { describe, expect, it } from "vitest";
import { createFocusStore } from "./focus-store.js";

describe("FocusStore without a den", () => {
  it("answers null and no-ops", () => {
    const s = createFocusStore(undefined);
    s.set("w/home", { workspace: "acme", since: "2026-12-01T00:00:00.000Z" });
    s.bindFeature("w/f", { workId: "work-acme-f1", domain: "acme" });
    expect([s.get("w/home"), s.ofConversation(7), s.complete({ workIds: ["x"], title: "t", id: "x" })]).toEqual([null, null, []]);
  });
});
