/** Golden bytes of the rebuild requests record (work-wolfpack-Xh0dUUm). */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createRebuildRequester, planHash, rebuildRequestsFile } from "./rebuild-requests.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});
const mkdir = () => {
  const d = mkdtempSync(join(tmpdir(), "rebuild-golden-"));
  dirs.push(d);
  return d;
};
const NOW = Date.parse("2026-11-21T00:00:00Z");
const plan = { planId: "p1", domain: "wp", sectionIds: ["s1"], assignment: [["e1", "s1"]] as Array<[string, string]> };

describe("rebuild requests file", () => {
  it("writes one-space JSON with no trailing newline, the default mode and no temp file", async () => {
    const d = mkdir();
    const r = createRebuildRequester({ dataDir: d, now: () => NOW, log: () => {}, preview: async (_x, started) => (started(), plan), notify: () => {} });
    expect(await r.onSplitDue("wp", [{ id: "s0", count: 31 }])).toBe("filed");
    const f = rebuildRequestsFile(d);
    const hash = planHash(plan);
    expect(readFileSync(f, "utf8")).toBe(
      `{\n "lastPreview": {\n  "wp": "2026-11-21T00:00:00.000Z"\n },\n "requests": [\n  {\n   "hash": "${hash}",\n   "domain": "wp",\n   "planId": "p1",\n   "sections": 1,\n   "entries": 1,\n   "oversize": [\n    {\n     "id": "s0",\n     "count": 31\n    }\n   ],\n   "filedAt": "2026-11-21T00:00:00.000Z"\n  }\n ]\n}`,
    );
    expect(statSync(f).mode & 0o777).toBe(0o666 & ~process.umask());
    expect(readdirSync(dirname(f))).toEqual(["rebuild-requests.json"]);
  });

  it("loads a hand-written file that has only lastPreview", async () => {
    const d = mkdir();
    mkdirSync(dirname(rebuildRequestsFile(d)), { recursive: true });
    writeFileSync(rebuildRequestsFile(d), '{"lastPreview":{"wp":"2026-11-20T23:00:00.000Z"}}');
    const r = createRebuildRequester({ dataDir: d, now: () => NOW, log: () => {}, preview: async () => plan, notify: () => {} });
    expect(await r.onSplitDue("wp", [])).toBe("rate-limited");
  });
});
