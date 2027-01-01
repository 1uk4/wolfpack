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
  it("is reused, under the commit it was built from, until console code changes", async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "export-repo-"));
    git("init", "-q");
    write(".gitignore", "node_modules/\nout/\n");
    write("apps/console/page.ts", "one");
    const built = commit();
    let builds = 0;
    const build = () => {
      builds++;
      write("apps/console/static-shell/out/index.html", `build ${builds}`);
    };
    const first = await ensureExport({ root, recording: true, build });
    expect(first).toMatchObject({ build: "static-export", commit: built, dirty: false, reused: false });

    write("docs/note.md", "unrelated");
    commit();
    const again = await ensureExport({ root, recording: true, build });
    expect(again).toMatchObject({ reused: true, commit: built, dirty: false });
    expect(fs.readFileSync(path.join(again.dir, "index.html"), "utf8")).toBe("build 1");

    write("apps/console/page.ts", "two");
    const changed = await ensureExport({ root, recording: true, build });
    expect(changed).toMatchObject({ reused: false, dirty: true });
    expect(fs.readFileSync(path.join(changed.dir, "index.html"), "utf8")).toBe("build 2");
  });
});
