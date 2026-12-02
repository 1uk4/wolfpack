import { describe, expect, it } from "vitest";
import { DEFAULT_STAGE_PHASES, LEGACY_STAGE_PHASES, isComplete, isDone } from "./index.js";

describe("phases", () => {
  it("counts shipped, live and cancelled as complete, not blocked or in_build", () => {
    expect(["shipped", "live", "cancelled"].map((s) => isComplete(s))).toEqual([true, true, true]);
    expect(["blocked", "in_build", "nope"].map((s) => isComplete(s))).toEqual([false, false, false]);
  });
  it("counts shipped and live as done, cancelled not", () => {
    expect(isDone("shipped")).toBe(true);
    expect(isDone("live")).toBe(true);
    expect(isDone("cancelled")).toBe(false);
  });
  it("maps the default stages to their phases", () => {
    expect(DEFAULT_STAGE_PHASES).toEqual({
      idea: "open", plan: "open", feasibility: "ready", approved: "ready",
      in_build: "active", blocked: "waiting", shipped: "done", live: "done", cancelled: "closed",
    });
  });
  it("counts the legacy archived stage as complete but not done", () => {
    expect(isComplete("archived", LEGACY_STAGE_PHASES)).toBe(true);
    expect(isDone("archived", LEGACY_STAGE_PHASES)).toBe(false);
    expect(isComplete("archived")).toBe(false);
  });
  it("counts a custom stage in the closed phase as complete", () => {
    expect(isComplete("dropped", { dropped: "closed" })).toBe(true);
    expect(isDone("dropped", { dropped: "closed" })).toBe(false);
  });
  it("uses a workspace's own phase map", () => {
    expect(isDone("released", { released: "done" })).toBe(true);
  });
});
