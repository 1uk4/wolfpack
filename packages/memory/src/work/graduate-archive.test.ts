// wolfpack-test: no-cache
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { KbRoots, WorkItem } from "@wolfpack/kb-core";
import { graduationDistillInput } from "./graduate.js";
import { withArchivedRecord } from "./graduate-archive.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const item = {
  id: "work-wp-feat0001",
  kind: "feature",
  title: "F",
  partOf: null,
  domain: "wp",
  stage: "shipped",
  successCriteria: null,
  log: [],
  dependsOn: [],
  graduated: null,
  container: false,
} as unknown as WorkItem;

describe("graduation reads the folded Record archive (work-wolfpack-9UtZoUZ)", () => {
  it("puts archived lines the Record no longer holds back into the distill input, once", () => {
    const dir = mkdtempSync(join(tmpdir(), "grad-arch-"));
    dirs.push(dir);
    const roots: KbRoots = { kbBase: join(dir, "base"), opsRoot: join(dir, "ops"), denLocal: dir };
    mkdirSync(join(roots.opsRoot, "record-archive"), { recursive: true });
    const old = "- 10:00 [hub·change] Old decision about caching <!-- src:o1 -->";
    // two fold snapshots, the second repeats the first's line
    writeFileSync(
      join(roots.opsRoot, "record-archive", `${item.id}.md`),
      `<!-- folded 1 -->\n${old}\n\n<!-- folded 2 -->\n${old}\n- 10:01 [hub·change] Second old line <!-- src:o2 -->\n\n`,
    );
    const body =
      "# F\n\n## Record\n\n- Earlier: Old decision about caching; Second old line <!-- src:o1,o2 -->\n- 11:00 [hub·change] New line <!-- src:o3 -->\n";
    const text = graduationDistillInput({ item, all: [item], rawBody: body, roots }).graduation.text;
    expect(text.match(/Old decision about caching/g)).toHaveLength(1); // the surviving Earlier summary is dropped
    expect(text).toContain("Second old line");
    expect(text).toContain("New line");
    expect(text.match(/\] Old decision about caching/g)).toHaveLength(1);
  });

  it("is unchanged when there is no archive", () => {
    const body = "# F\n\n## Record\n\n- 11:00 [hub·change] Only line <!-- src:o3 -->\n";
    const a = graduationDistillInput({ item, all: [item], rawBody: body }).graduation.text;
    const dir = mkdtempSync(join(tmpdir(), "grad-arch-"));
    dirs.push(dir);
    const b = graduationDistillInput({ item, all: [item], rawBody: body, roots: { kbBase: dir, opsRoot: dir, denLocal: dir } }).graduation.text;
    expect(b).toBe(a);
  });

  it("orders archived lines oldest first before the surviving ones, drops the surviving Earlier line, dedupes on src id", () => {
    const archive =
      "<!-- folded 1 -->\n- 09:00 [hub·change] A <!-- src:a -->\n- 09:01 [hub·change] B <!-- src:b -->\n\n<!-- folded 2 -->\n- 09:01 [hub·change] B again <!-- src:b -->\n- 09:02 [hub·change] C <!-- src:c -->\n";
    const body = "## Record\n\n- Earlier: A; B; C <!-- src:a,b,c -->\n- 10:00 [hub·change] D <!-- src:d -->\n- 10:01 [hub·change] C copy <!-- src:c -->";
    const out = withArchivedRecord(body, archive);
    expect(out).toBe(
      "## Record\n\n- 09:00 [hub·change] A <!-- src:a -->\n- 09:01 [hub·change] B <!-- src:b -->\n- 10:00 [hub·change] D <!-- src:d -->\n- 10:01 [hub·change] C copy <!-- src:c -->",
    );
  });

  it("past the cap keeps the newest archived lines and leads with an omitted count", () => {
    const n = 40;
    const archive = Array.from({ length: n }, (_, i) => `- 09:00 [hub·change] L${i} ${"x".repeat(200)} <!-- src:s${i} -->`).join("\n");
    const out = withArchivedRecord("## Record\n\n- 10:00 [hub·change] live <!-- src:z -->", archive);
    const m = /_\((\d+) earlier lines omitted\)_/.exec(out);
    expect(m).not.toBeNull();
    const omitted = Number(m![1]);
    expect(out).toContain(`L${n - 1} `);
    expect(out).not.toContain(`L${omitted - 1} `);
    expect(out).toContain(`L${omitted} `);
    expect(out.length).toBeLessThan(6400);
  });

  it("keeps the surviving Earlier line when every archived line is already in the Record", () => {
    const body = "## Record\n\n- Earlier: A <!-- src:a -->\n- 10:00 [hub·change] A <!-- src:a -->";
    expect(withArchivedRecord(body, "<!-- folded 1 -->\n- 09:00 [hub·change] A <!-- src:a -->\n")).toBe(body);
  });

  it("reads nothing when the archive is not on the graduating machine (opsRoot without the file)", () => {
    const dir = mkdtempSync(join(tmpdir(), "grad-arch-"));
    dirs.push(dir);
    const body = "# F\n\n## Record\n\n- Earlier: A <!-- src:a -->\n- 10:00 [hub·change] B <!-- src:b -->\n";
    const text = graduationDistillInput({ item, all: [item], rawBody: body, roots: { kbBase: dir, opsRoot: join(dir, "elsewhere"), denLocal: dir } }).graduation
      .text;
    expect(text).toContain("Earlier: A");
  });
});
