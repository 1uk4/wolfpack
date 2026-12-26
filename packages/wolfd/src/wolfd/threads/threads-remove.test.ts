import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { removeThread } from "./threads.js";

let den: string | undefined;
afterEach(() => {
  if (den) rmSync(den, { recursive: true, force: true });
});

describe("removing a thread", () => {
  it("deletes its queued inputs even when its held file cannot be deleted", () => {
    den = mkdtempSync(join(tmpdir(), "den-"));
    mkdirSync(join(den, "held", "w%2Fx.json"), { recursive: true }); // a directory: the delete fails
    mkdirSync(join(den, "queued"), { recursive: true });
    writeFileSync(join(den, "queued", "w%2Fx.json"), "[]");
    removeThread(den, "w/x", () => {});
    expect(existsSync(join(den, "queued", "w%2Fx.json"))).toBe(false);
  });
});
