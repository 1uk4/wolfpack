import { describe, expect, it } from "vitest";
import { parseRecordLines, stripSources } from "./record-sources.js";

const record = [
  "- Added cache <!-- src:3f169991c78c7d5c -->",
  "- Fixed TTL <!-- src:a,b -->",
  "- Kept <!-- rollup:item id=x --> here <!-- src: c@2026-10-27T10:00:00.000Z d@2026-10-27T10:00:00.000Z -->",
  "- Batch <!-- src[batch]:e -->",
  "- Note <!-- keep me -->",
].join("\n");

describe("source comments", () => {
  it("are stripped with or without a space before the ids, leaving other comments", () => {
    expect(stripSources(record)).toBe("- Added cache\n- Fixed TTL\n- Kept <!-- rollup:item id=x --> here\n- Batch\n- Note <!-- keep me -->");
  });

  it("give one ref per id whether the ids are separated by commas or spaces", () => {
    expect(parseRecordLines(record).map((l) => l.sources.map((s) => s.id))).toEqual([["3f169991c78c7d5c"], ["a", "b"], ["c", "d"], ["e"], []]);
  });
});
