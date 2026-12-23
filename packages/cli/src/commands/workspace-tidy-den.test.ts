import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readRunning } from "./workspace-tidy.js";

let den: string;
afterEach(() => fs.rmSync(den, { recursive: true, force: true }));
const mk = (threads?: unknown) => {
  den = fs.mkdtempSync(path.join(os.tmpdir(), "wp-den-"));
  if (threads) {
    fs.mkdirSync(path.join(den, "wolfd"));
    fs.writeFileSync(path.join(den, "wolfd", "threads.json"), JSON.stringify({ threads }));
  }
  return den;
};

describe("readRunning", () => {
  it("lists worktrees of open threads, not closed or archived ones", () => {
    const t = (id: string, wsPath: string, extra = {}) => ({ id, conversationId: id, kind: "feature", workItemId: id, workspace: { path: wsPath }, ...extra });
    expect(readRunning(mk([t("a", "/x/a"), t("b", "/x/b", { closedReason: "done" }), t("c", "/x/c", { archived: true })]))).toEqual(["/x/a"]);
  });
  it("also lists sub-agent worktrees recorded in child-threads.json", () => {
    mk([]);
    fs.writeFileSync(
      path.join(den, "wolfd", "child-threads.json"),
      JSON.stringify({
        threads: [
          { id: "c", child: { workspace: { path: "/x/sub" } } },
          { id: "d", child: {} },
        ],
      }),
    );
    expect(readRunning(den)).toEqual(["/x/sub"]);
  });
  it("with activeChildrenOnly a finished sub-agent no longer counts as in use, a running one does", () => {
    mk([]);
    fs.writeFileSync(
      path.join(den, "wolfd", "child-threads.json"),
      JSON.stringify({
        threads: [
          { id: "c", summary: { state: "done" }, child: { workspace: { path: "/x/done" } } },
          { id: "d", summary: { state: "running" }, child: { workspace: { path: "/x/live" } } },
        ],
      }),
    );
    expect(readRunning(den, true)).toEqual(["/x/live"]);
    expect(readRunning(den)).toEqual(["/x/done", "/x/live"]);
  });
  it("also protects sub-agent worktrees listed only in an old-shape subagents.json, and unions both files", () => {
    mk([]);
    fs.writeFileSync(path.join(den, "wolfd", "subagents.json"), JSON.stringify({ children: [{ id: "c", workspace: { path: "/x/old" } }] }));
    expect(readRunning(den)).toEqual(["/x/old"]);
    fs.writeFileSync(path.join(den, "wolfd", "child-threads.json"), JSON.stringify({ threads: [{ id: "d", child: { workspace: { path: "/x/new" } } }] }));
    expect(readRunning(den)?.sort()).toEqual(["/x/new", "/x/old"]);
    fs.writeFileSync(path.join(den, "wolfd", "subagents.json"), "{not json");
    expect(readRunning(den)).toBeNull();
  });
  it("is empty when the den has no thread file and null when the den is missing or unreadable", () => {
    expect(readRunning(mk())).toEqual([]);
    expect(readRunning(path.join(den, "nope"))).toBeNull();
    fs.mkdirSync(path.join(den, "wolfd"));
    fs.writeFileSync(path.join(den, "wolfd", "threads.json"), "{not json");
    expect(readRunning(den)).toBeNull();
  });
});
