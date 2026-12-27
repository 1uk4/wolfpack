// wolfpack-test: no-cache
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { recordArchiveFile, type KbRoots } from "@wolfpack/kb-core";
import { DEFAULT_WORKSPACE_SHAPE, recordLimits } from "@wolfpack/protocol";
import { archiveFolded } from "./record-archive.js";
import { appendRecordLines } from "./work-writes.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});
const rootsOf = (): KbRoots => {
  const dir = mkdtempSync(join(tmpdir(), "rec-arch-"));
  dirs.push(dir);
  return { kbBase: join(dir, "kb", "base"), opsRoot: join(dir, "kb", "ops"), denLocal: dir };
};

describe("Record archive (work-wolfpack-9UtZoUZ)", () => {
  it("each fold appends a stamped block of exactly the dropped bullets, with the injected clock", () => {
    const roots = rootsOf();
    archiveFolded(roots, "work-wp-abc", ["- a", "- b"], new Date("2026-12-01T10:00:00Z"));
    archiveFolded(roots, "work-wp-abc", ["- c"], new Date("2026-12-02T10:00:00Z"));
    expect(readFileSync(recordArchiveFile(roots, "work-wp-abc"), "utf-8")).toBe(
      "<!-- folded 2026-12-01T10:00:00.000Z -->\n- a\n- b\n\n<!-- folded 2026-12-02T10:00:00.000Z -->\n- c\n\n",
    );
  });

  it("a Record with no bullets that cannot fit is refused with log_full, not folded", () => {
    const limits = { ...recordLimits(DEFAULT_WORKSPACE_SHAPE, "task"), totalMax: 300 };
    const body = `# T\n\n## Record\n\n${"prose ".repeat(60)}\n`;
    const line = { at: "2026-12-01T10:00:00Z", src: "hub", kind: "change" as const, text: "new line", ids: ["n1"] };
    expect(() => appendRecordLines(body, "task", [line], undefined, limits)).toThrow(/Record is full/);
  });

  it("the archive path is under opsRoot", () => {
    const roots = rootsOf();
    const f = recordArchiveFile(roots, "work-wp-abc");
    expect(f.startsWith(roots.opsRoot + "/")).toBe(true);
  });
});
