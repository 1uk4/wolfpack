/** Golden bytes of the workspace docs store (work-wolfpack-Xh0dUUm). */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { workspaceDocsDir } from "../../ports/layout.js";
import { deleteDoc, getDoc, listDocs, putDoc } from "./workspace-docs.js";

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "hubd-wdocs-"));
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

describe("workspace docs on disk", () => {
  it("writes two-space JSON plus a newline with the default mode, and a tombstone the same way", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-01T00:00:00.000Z"));
    await putDoc(dir, "ws", "instructions", "hi", 0, "lu");
    const f = join(workspaceDocsDir(dir, "ws"), "instructions.json");
    const doc = '{"name":"instructions","revision":1,"updatedAt":"2026-11-01T00:00:00.000Z","updatedBy":"lu","deleted":false,"bytes":2,"text":"hi"}';
    const want = JSON.stringify(JSON.parse(`{"name":"instructions","current":${doc},"history":[${doc}]}`), null, 2) + "\n";
    expect(readFileSync(f, "utf8")).toBe(want);
    expect(readFileSync(f, "utf8").split("\n").slice(0, 4)).toEqual(["{", '  "name": "instructions",', '  "current": {', '    "name": "instructions",']);
    expect(statSync(f).mode & 0o777).toBe(0o666 & ~process.umask());
    await deleteDoc(dir, "ws", "instructions", 1, "lu");
    expect((await getDoc(dir, "ws", "instructions"))?.deleted).toBe(true);
    expect(readdirSync(workspaceDocsDir(dir, "ws"))).toEqual(["instructions.json"]);
  });

  it("loads hand-written files, skips an unreadable one, and lists nothing for a missing dir", async () => {
    expect((await listDocs(dir, "none", false)).standards).toEqual([]);
    const d = workspaceDocsDir(dir, "ws");
    mkdirSync(d, { recursive: true });
    const cur = { name: "style", revision: 4, updatedAt: "t", updatedBy: "x", deleted: false, bytes: 1, text: "s" };
    writeFileSync(join(d, "standard.style.json"), JSON.stringify({ name: "style", current: cur, history: [cur] }));
    writeFileSync(join(d, "standard.bad.json"), "{nope");
    expect(await getDoc(dir, "ws", "style")).toEqual(cur);
    const m = await listDocs(dir, "ws", false);
    expect(m.instructions).toBeNull();
    expect(m.standards).toEqual([{ name: "style", revision: 4, updatedAt: "t", updatedBy: "x", deleted: false, bytes: 1 }]);
    expect(await getDoc(dir, "ws", "bad").catch(() => "threw")).toBe("threw");
  });
});
