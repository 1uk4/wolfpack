import { describe, expect, it } from "vitest";
import { renderReport } from "./report.js";

const header = { v: 1, run: "r1", commit: "abc123", dirty: false, build: "static-export", load: 0.5, cpus: 2, dataSize: null, conditions: ["slow-hub-300ms"] };
const record = (name: string, more: object = {}) => ({ v: 1, t: 5, src: "console", kind: "span", name, ...more });
const run = (records: object[], more: object = {}) => [{ ...header, ...more }, ...records].map((line) => JSON.stringify(line)).join("\n");
const slow = [
  record("recorder.cost", { ms: 2 }),
  record("long-task", { ms: 450 }),
  record("loop.delay.max", { src: "wolf", ms: 5 }),
  record("loop.delay.max", { src: "hub", ms: 5 }),
];
const section = (text: string, title: string) => text.split(/^## /m).find((part) => part.startsWith(title)) ?? "";

describe("the debug report", () => {
  it("keeps what failed apart from what is not proven, and gives the reason", () => {
    const three = renderReport([run(slow), run(slow), run(slow)], "text");
    expect(section(three, "Failed")).toContain("no long block");
    expect(section(three, "Not proven")).not.toContain("no long block");
    const one = renderReport([run(slow)], "text");
    expect(section(one, "Failed")).not.toContain("no long block");
    expect(section(one, "Not proven")).toContain("no long block");
    expect(section(one, "Not proven")).toContain("1 run(s), 3 needed");
    expect(section(one, "Starting limits")).toContain("long block, ms: 200");
  });

  it("shows conditions and measurements it has never heard of, as text and not as markup", () => {
    const text = run([record("made.up-gauge", { kind: "sample", ms: 7 })], { conditions: ["new-condition-<img src=x>"] });
    const html = renderReport([text], "html");
    expect(html).toContain("made.up-gauge");
    expect(html).toContain("new-condition-&lt;img src=x&gt;");
    expect(html).not.toContain("<img");
  });

  it("shows the commit of a reused console export beside the code's own", () => {
    const text = renderReport([run(slow, { consoleExportCommit: "0ld456" })], "text");
    expect(text).toContain("abc123");
    expect(text).toContain("0ld456");
  });

  it("says why runs cannot be judged together, and what to do with no run", () => {
    expect(renderReport([run(slow), run(slow, { commit: "def456" })], "text")).toContain("refused: runs differ in commit");
    expect(renderReport([], "text")).toContain("No records yet");
  });
});
