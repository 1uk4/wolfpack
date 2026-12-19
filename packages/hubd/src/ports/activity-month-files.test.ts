import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createActivityMonthFilesPort } from "./activity-month-files.js";

const tmp: string[] = [];
afterEach(() => {
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

describe("activity month files port", () => {
  it("append creates the directory and adds the text verbatim; readText, listNames and sizeOf see it", () => {
    const d = mkdtempSync(join(tmpdir(), "hubd-amf-"));
    tmp.push(d);
    const p = createActivityMonthFilesPort();
    const dir = join(d, "a", "b");
    const f = join(dir, "x.jsonl");
    p.append(dir, f, "one\n");
    p.append(dir, f, "two\n");
    expect(readFileSync(f, "utf8")).toBe("one\ntwo\n");
    expect(p.readText(f)).toBe("one\ntwo\n");
    expect(p.listNames(dir)).toEqual(["x.jsonl"]);
    expect(p.sizeOf(f)).toBe(8);
  });

  it("a missing file reads as undefined; a missing dir or file throws on list and size", () => {
    const p = createActivityMonthFilesPort();
    expect(p.readText("/nonexistent-hubd/x")).toBeUndefined();
    expect(() => p.listNames("/nonexistent-hubd")).toThrow();
    expect(() => p.sizeOf("/nonexistent-hubd/x")).toThrow();
  });
});
