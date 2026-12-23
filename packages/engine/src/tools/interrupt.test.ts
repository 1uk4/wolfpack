import { describe, expect, it } from "vitest";
import { describeCut } from "./interrupt.js";

describe("describeCut", () => {
  it("names the tool, args, kind and elapsed time and tells the model to check state", () => {
    expect(describeCut("bash", { command: "git checkout x" }, 3200, "stop")).toBe(
      "interrupted by owner (stop): bash `git checkout x` (killed after 3.2s). State unknown: check it first (e.g. git status).",
    );
  });
  it("marks a steer, truncates long commands to 80 chars and keeps partial output", () => {
    const out = describeCut("bash", { command: "x".repeat(200) }, 100, "steer", "partial\n");
    expect(out.startsWith("partial\n\ninterrupted by owner (steer): bash `" + "x".repeat(79) + "…`")).toBe(true);
  });
});
