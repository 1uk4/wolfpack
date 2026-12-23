import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readStamps, stampMessage } from "./focus-stamps.js";

let den: string;
beforeEach(() => {
  den = mkdtempSync(join(tmpdir(), "stamps-"));
});
afterEach(() => {
  rmSync(den, { recursive: true, force: true });
});

describe("focus stamps", () => {
  it("records the focus of a message at write (without `since`) and null for no focus", () => {
    stampMessage(den, "alpha/home", "1:5", { workspace: "acme", itemId: "work-acme-T1", featureId: "work-acme-F1", since: "2026-01-01T00:00:00.000Z" });
    stampMessage(den, "alpha/home", "1:6", null);
    expect(readStamps(den, "alpha/home")).toEqual(
      new Map([
        ["1:5", { workspace: "acme", itemId: "work-acme-T1", featureId: "work-acme-F1" }],
        ["1:6", null],
      ]),
    );
  });

  it("first write per entry wins: a replayed stamp under a later focus never overwrites", () => {
    stampMessage(den, "t/x", "1:5", { workspace: "acme", itemId: "A" });
    stampMessage(den, "t/x", "1:5", { workspace: "acme", itemId: "B" });
    stampMessage(den, "t/x", "1:5", null);
    expect(readStamps(den, "t/x").get("1:5")).toEqual({ workspace: "acme", itemId: "A" });
  });

  it("an unknown thread has no stamps", () => {
    expect(readStamps(den, "nope").size).toBe(0);
  });
});
