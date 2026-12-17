import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createChangeTracker } from "./changes/index.js";
import { HttpError } from "./http-error.js";
import { threadChanges, workspaceDiff, workspaceFile, workspaceTree, type WorkspaceApiDeps } from "./workspace-api.js";

let base: string;
let root: string;
let den: string;
let deps: WorkspaceApiDeps;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "wsapi-"));
  root = join(base, "root");
  den = join(base, "den");
  mkdirSync(root);
  mkdirSync(den);
  deps = { changes: createChangeTracker({ denDir: den }), branches: undefined, roots: () => [root] };
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const code = async (p: Promise<unknown>) => p.then(() => "ok", (e) => (e instanceof HttpError ? e.code : String(e)));

describe("workspace file route", () => {
  it("returns text content and size for a file under a registered root", async () => {
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src/a.txt"), "héllo\n");
    expect(await workspaceFile(deps, root, "src/a.txt", null)).toEqual({ path: "src/a.txt", size: 7, binary: false, truncated: false, content: "héllo\n" });
  });
  it("rejects .., absolute and NUL paths with invalid_request", async () => {
    writeFileSync(join(base, "secret"), "s");
    for (const p of ["../secret", "a/../../secret", join(base, "secret"), "a\0b"]) expect(await code(workspaceFile(deps, root, p, null))).toBe("invalid_request");
  });
  it("refuses a symlink that escapes the tree with forbidden", async () => {
    writeFileSync(join(base, "secret"), "s");
    symlinkSync(join(base, "secret"), join(root, "link"));
    symlinkSync(base, join(root, "dirlink"));
    expect(await code(workspaceFile(deps, root, "link", null))).toBe("forbidden");
    expect(await code(workspaceFile(deps, root, "dirlink/secret", null))).toBe("forbidden");
  });
  it("accepts a symlink to a registered root and still confines files to it", async () => {
    writeFileSync(join(root, "a.txt"), "x");
    symlinkSync(root, join(base, "rootlink"));
    expect((await workspaceFile(deps, join(base, "rootlink"), "a.txt", null)).content).toBe("x");
  });
  it("refuses an unregistered root with forbidden", async () => {
    mkdirSync(join(base, "other"));
    writeFileSync(join(base, "other/a.txt"), "x");
    expect(await code(workspaceFile(deps, join(base, "other"), "a.txt", null))).toBe("forbidden");
  });
  it("returns no content for a binary file and refuses directories", async () => {
    writeFileSync(join(root, "b.bin"), Buffer.from([1, 0, 2]));
    mkdirSync(join(root, "d"));
    expect(await workspaceFile(deps, root, "b.bin", null)).toEqual({ path: "b.bin", size: 3, binary: true, truncated: false });
    expect(await code(workspaceFile(deps, root, "d", null))).toBe("invalid_request");
  });
  it("truncates at max, defaulting to 1 MiB and clamping to 2 MiB", async () => {
    writeFileSync(join(root, "big.txt"), "a".repeat(1024 * 1024 + 10));
    writeFileSync(join(root, "huge.txt"), "a".repeat(3 * 1024 * 1024));
    const d = await workspaceFile(deps, root, "big.txt", null);
    expect([d.truncated, d.content!.length, d.size]).toEqual([true, 1024 * 1024, 1024 * 1024 + 10]);
    const m = await workspaceFile(deps, root, "big.txt", "5");
    expect([m.truncated, m.content]).toEqual([true, "aaaaa"]);
    expect((await workspaceFile(deps, root, "huge.txt", "99999999")).content!.length).toBe(2 * 1024 * 1024);
  });
});

describe("workspace tree route", () => {
  it("refuses an unregistered root before touching git", async () => {
    expect(await code(workspaceTree(deps, base, false))).toBe("not_found"); // no branch index on this wolf
    deps.branches = { tree: async () => { throw new Error("must not be called"); } } as unknown as WorkspaceApiDeps["branches"];
    expect(await code(workspaceTree(deps, base, false))).toBe("forbidden");
  });
});

describe("change set and diff routes", () => {
  it("serve what the tracker holds after a real edit", async () => {
    const t = deps.changes!;
    const f = join(root, "f.txt");
    writeFileSync(f, "a\n");
    const set = t.openSet({ threadId: "w/home", root });
    await t.noteTouch(set.id, f);
    writeFileSync(f, "a\nb\n");
    await t.noteBash(set.id);
    const one = threadChanges(deps, "w/home", set.id) as { set: { files: unknown[] } };
    expect(one.set.files).toEqual([{ path: "f.txt", status: "M", added: 1, removed: 0, binary: false, source: "journal" }]);
    expect((threadChanges(deps, "w/home", null) as { sets: unknown[] }).sets).toHaveLength(1);
    expect(((await workspaceDiff(deps, set.id, "f.txt", false)) as { diff: string }).diff).toContain("+b");
    expect(() => threadChanges(deps, "other/home", set.id)).toThrow(HttpError);
  });
});
