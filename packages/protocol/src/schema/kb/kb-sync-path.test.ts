import { describe, expect, it } from "vitest";
import { KB_COMMIT_PATH, KB_SYNC_PATH, LinkFrameSchema } from "../../index.js";

describe("KB_SYNC_PATH", () => {
  it("accepts the sync grammar", () => {
    for (const p of ["entries/kb-a-1.md", "versions/kb-a-1/2026-01-01.md", "INDEX.md", "_digest.json", "_registry.md"]) expect(KB_SYNC_PATH.test(p)).toBe(true);
  });
  it("admits retired entries and their index, commit and sync alike, and rejects traversal under retired/", () => {
    for (const re of [KB_SYNC_PATH, KB_COMMIT_PATH]) {
      for (const p of ["retired/kb-a-1234567.md", "RETIRED.md"]) expect(re.test(p)).toBe(true);
      for (const p of ["retired/../INDEX.md", "retired/a/b.md", "retired/.md/../x.md", "retired/x.txt", "RETIRED.md/x"]) expect(re.test(p)).toBe(false);
    }
  });
  it("rejects dot segments", () => {
    for (const p of ["versions/../INDEX.md", "versions/./x.md", "entries/../x.md", "../INDEX.md", "versions/..//x.md"])
      expect(KB_SYNC_PATH.test(p)).toBe(false);
  });
});

describe("grants frame", () => {
  it("parses", () => {
    expect(LinkFrameSchema.safeParse({ t: "grants", domains: ["a"] }).success).toBe(true);
    expect(LinkFrameSchema.safeParse({ t: "welcome", v: 1, heartbeatMs: 1, deadAfterMs: 2 }).success).toBe(true);
  });
});
