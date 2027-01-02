import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script
import { ensureExport } from "./console-export.mjs";

let root: string | undefined;
afterEach(() => root && fs.rmSync(root, { recursive: true, force: true }));

const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: root, encoding: "utf8" });
const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(root!, file)), { recursive: true });
  fs.writeFileSync(path.join(root!, file), text);
};
const commit = () => (git("add", "-A"), git("commit", "-qm", "c"), git("rev-parse", "--short=12", "HEAD").trim());

describe("console export for debug runs", () => {
  it("is reused until console code changes, while commit and tree describe the code at run time", async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "export-repo-"));
    git("init", "-q");
    write(".gitignore", "node_modules/\nout/\nout-debug/\n");
    write("apps/console/page.ts", "one");
    const built = commit();
    let builds = 0;
    const build = ({ out = path.join(root!, "apps/console/static-shell/out") }) => {
      builds++;
      fs.mkdirSync(out, { recursive: true });
      fs.writeFileSync(path.join(out, "index.html"), `build ${builds}`);
    };
    write("apps/console/static-shell/out/index.html", "served by a local preview");
    const first = await ensureExport({ root, recording: true, build });
    expect(first).toMatchObject({ build: "static-export", commit: built, dirty: false, reused: false });

    write("docs/note.md", "unrelated");
    const head = commit();
    const again = await ensureExport({ root, recording: true, build });
    expect(again).toMatchObject({ reused: true, commit: head, dirty: false, consoleExportCommit: built });
    expect(fs.readFileSync(path.join(root, "apps/console/static-shell/out/index.html"), "utf8")).toBe("served by a local preview");
    expect(fs.readFileSync(path.join(again.dir, "index.html"), "utf8")).toBe("build 1");

    write("apps/console/page.ts", "two");
    const changed = await ensureExport({ root, recording: true, build });
    expect(changed).toMatchObject({ reused: false, dirty: true });
    expect(fs.readFileSync(path.join(changed.dir, "index.html"), "utf8")).toBe("build 2");

    write("apps/console/page.ts", "one");
    write("1x/2030-01-02T03-58-03-449Z-185418.jsonl", "{}");
    write("10x/2030-01-02T04-06-43-902Z-187528.jsonl", "{}");
    expect(await ensureExport({ root, recording: true, build })).toMatchObject({ dirty: false });
    write("apps/console/page.ts", "two");

    write("packages/hubd/new.ts", "one");
    const hub = await ensureExport({ root, recording: true, build });
    write("packages/hubd/new.ts", "two");
    const other = await ensureExport({ root, recording: true, build });
    expect(other).toMatchObject({ reused: true, dirty: true });
    expect(other.tree).not.toBe(hub.tree);
  });
});
