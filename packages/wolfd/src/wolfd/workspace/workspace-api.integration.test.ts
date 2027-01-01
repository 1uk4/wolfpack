import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createChangeTracker } from "@wolfpack/workspaces";
import { HttpError } from "../http-error.js";
import {
  createWorkspaceApiState,
  threadChangeList,
  threadChangeSet,
  workspaceBaseDiff,
  workspaceDiff,
  workspaceFile,
  workspaceTree,
  type WorkspaceApiDeps,
} from "./workspace-api.js";
import { workspaceListing } from "./workspace-listing.js";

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
  deps = {
    changes: createChangeTracker({ denDir: den }),
    branches: undefined,
    roots: () => [root],
    ownsThread: (id) => id === "w/home",
    state: createWorkspaceApiState(),
  };
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const reason = async (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e) => (e instanceof HttpError ? `${e.code}:${e.details?.reason ?? ""}` : String(e)),
  );
const code = async (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e) => (e instanceof HttpError ? e.code : String(e)),
  );

describe("workspace file route", () => {
  it("never reads or lists the den's service keys, even with the den inside a root", async () => {
    const wolfDen = join(root, "den");
    mkdirSync(join(wolfDen, "connections"), { recursive: true });
    writeFileSync(join(wolfDen, "connections/cn-a.json"), "secret");
    symlinkSync(join(wolfDen, "connections/cn-a.json"), join(root, "link.txt"));
    execFileSync("git", ["init", "-q"], { cwd: root });
    const guarded = { ...deps, den: wolfDen };
    for (const path of ["den/connections/cn-a.json", "link.txt"]) expect(await reason(workspaceFile(guarded, root, path, null))).toBe("forbidden:denied");
    expect(await reason(workspaceListing(guarded, root, "den/connections"))).toBe("forbidden:denied");
    expect((await workspaceListing(guarded, root, "den")).dirs).toEqual([]);
  });

  it("returns text content and size for a file under a registered root", async () => {
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src/a.txt"), "héllo\n");
    expect(await workspaceFile(deps, root, "src/a.txt", null)).toEqual({ path: "src/a.txt", size: 7, binary: false, truncated: false, content: "héllo\n" });
  });
  it("rejects .., absolute and NUL paths with invalid_request", async () => {
    writeFileSync(join(base, "secret"), "s");
    for (const p of ["../../secret", "a/../../secret", join(base, "secret"), "a\0b"])
      expect(await code(workspaceFile(deps, root, p, null))).toBe("invalid_request");
  });
  it("refuses a sibling whose name starts with the root's name", async () => {
    mkdirSync(join(base, "root-evil"));
    writeFileSync(join(base, "root-evil/a.txt"), "x");
    symlinkSync(join(base, "root-evil"), join(root, "sib"));
    expect(await code(workspaceFile(deps, root, "sib/a.txt", null))).toBe("forbidden");
    expect(await code(workspaceFile(deps, join(base, "root-evil"), "a.txt", null))).toBe("forbidden");
  });
  it("refuses secret-like paths with forbidden and reason denied, also through a symlink", async () => {
    mkdirSync(join(root, ".git"));
    mkdirSync(join(root, ".Git"), { recursive: true });
    mkdirSync(join(root, "den"));
    mkdirSync(join(root, "a"));
    mkdirSync(join(root, ".wolfpack/keys"), { recursive: true });
    const names = [
      ".Git/config",
      ".ENV",
      ".git/config",
      ".env",
      ".env.local",
      "a/b.pem",
      "k.key",
      "c.p12",
      "c.pfx",
      "id_rsa",
      "id_ed25519.pub",
      "id_ecdsa",
      ".npmrc",
      ".netrc",
      "den/session.sqlite",
      "den/session.sqlite-wal",
      ".wolfpack/keys/x.txt",
    ];
    for (const n of names) writeFileSync(join(root, n), "secret");
    for (const n of names) expect([n, await reason(workspaceFile(deps, root, n, null))]).toEqual([n, "forbidden:denied"]);
    symlinkSync(join(root, ".env"), join(root, "innocent.txt"));
    expect(await reason(workspaceFile(deps, root, "innocent.txt", null))).toBe("forbidden:denied");
    writeFileSync(join(root, "session.sqlite"), "x"); // outside a den dir: readable
    expect(await code(workspaceFile(deps, root, "session.sqlite", null))).toBe("ok");
  });
  it("does not cut a multibyte character at the cap", async () => {
    writeFileSync(join(root, "u.txt"), "aé€b"); // a(1) é(2) €(3) b(1)
    expect(await workspaceFile(deps, root, "u.txt", "2")).toMatchObject({ truncated: true, content: "a" });
    expect(await workspaceFile(deps, root, "u.txt", "5")).toMatchObject({ truncated: true, content: "aé" });
    expect(await workspaceFile(deps, root, "u.txt", "6")).toMatchObject({ truncated: true, content: "aé€" });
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
  it("serves a second fresh=1 inside 2 s from the cache", async () => {
    const calls: unknown[] = [];
    let clock = 1000;
    deps.now = () => clock;
    deps.branches = {
      tree: async (_r: string, o?: unknown) => {
        calls.push(o);
        return { kind: "home", path: root, children: [] };
      },
    } as unknown as WorkspaceApiDeps["branches"];
    await workspaceTree(deps, root, true);
    clock += 500;
    await workspaceTree(deps, root, true);
    clock += 2000;
    await workspaceTree(deps, root, true);
    expect(calls).toEqual([{ fresh: true }, undefined, { fresh: true }]);
  });
  it("refuses an unregistered root before touching git", async () => {
    expect(await code(workspaceTree(deps, base, false))).toBe("not_found"); // no branch index on this wolf
    deps.branches = {
      tree: async () => {
        throw new Error("must not be called");
      },
    } as unknown as WorkspaceApiDeps["branches"];
    expect(await code(workspaceTree(deps, base, false))).toBe("forbidden");
  });
});

describe("change set and diff routes", () => {
  async function seeded() {
    const tr = deps.changes!;
    const f = join(root, "f.txt");
    writeFileSync(f, "a\n");
    const set = tr.openSet({ threadId: "w/home", root });
    await tr.noteTouch(set.id, f);
    writeFileSync(f, "a\nb\n");
    await tr.noteBash(set.id);
    return set;
  }
  it("serve what the tracker holds after a real edit", async () => {
    const set = await seeded();
    expect(threadChangeSet(deps, "w/home", set.id).set.files).toEqual([{ path: "f.txt", status: "M", added: 1, removed: 0, binary: false, source: "journal" }]);
    expect(threadChangeList(deps, "w/home").sets).toHaveLength(1);
    expect((await workspaceDiff(deps, set.id, "f.txt")).diff).toContain("+b");
    expect(() => threadChangeSet(deps, "other/home", set.id)).toThrow(HttpError);
  });
  it("refuses a set whose thread this wolf does not host, and denied diff paths", async () => {
    const set = await seeded();
    deps.ownsThread = () => false;
    expect(await code(workspaceDiff(deps, set.id, "f.txt"))).toBe("not_found");
    expect(await code(Promise.resolve().then(() => workspaceBaseDiff(deps, set.id)))).toBe("not_found");
    deps.ownsThread = () => true;
    expect(await reason(workspaceDiff(deps, set.id, ".env"))).toBe("forbidden:denied");
  });
  it("refuses a diff of the den's service keys, also a deleted file reached through a symlinked root", async () => {
    const keys = join(den, "connections");
    mkdirSync(keys);
    writeFileSync(join(keys, "cn-a.json"), "secret");
    const link = join(base, "link");
    symlinkSync(base, link);
    deps.den = den;
    const set = deps.changes!.openSet({ threadId: "w/home", root: link });
    expect(await reason(workspaceDiff(deps, set.id, "den/connections/cn-a.json"))).toBe("forbidden:denied");
    rmSync(join(keys, "cn-a.json"));
    expect(await reason(workspaceDiff(deps, set.id, "den/connections/cn-a.json"))).toBe("forbidden:denied");
  });
  it("never reads, lists or diffs the sign-in files of the den", async () => {
    const tokens = join(root, "den/connections/tokens");
    mkdirSync(tokens, { recursive: true });
    for (const name of ["cn-a.json", "cn-a.lock"]) writeFileSync(join(tokens, name), "secret");
    deps.den = join(root, "den");
    const set = deps.changes!.openSet({ threadId: "w/home", root });
    for (const name of ["cn-a.json", "cn-a.lock"]) {
      const path = `den/connections/tokens/${name}`;
      expect(await reason(workspaceFile(deps, root, path, null))).toBe("forbidden:denied");
      expect(await reason(workspaceDiff(deps, set.id, path))).toBe("forbidden:denied");
    }
    expect(await reason(workspaceListing(deps, root, "den/connections/tokens"))).toBe("forbidden:denied");
  });
  it("refuses the key folder under another spelling, and when the folder itself is gone", async () => {
    deps.den = den;
    const set = deps.changes!.openSet({ threadId: "w/home", root: base });
    for (const path of ["den/Connections/cn-a.json", "den/connections/cn-a.json"])
      expect(await reason(workspaceDiff(deps, set.id, path))).toBe("forbidden:denied");
  });
  it("leaves the den's service keys out of the base diff", async () => {
    mkdirSync(join(root, "den/connections"), { recursive: true });
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: root });
    git("init", "-q", "-b", "main");
    writeFileSync(join(root, "den/connections/cn-tracked.json"), "secret\n");
    writeFileSync(join(root, "kept.txt"), "a\n");
    git("add", ".");
    git("commit", "-qm", "first");
    writeFileSync(join(root, "den/connections/cn-tracked.json"), "secret2\n");
    writeFileSync(join(root, "den/connections/cn-new.json"), "secret\n");
    symlinkSync("den/connections/cn-new.json", join(root, "link.txt"));
    writeFileSync(join(root, "kept.txt"), "b\n");
    deps.den = join(root, "den");
    const set = deps.changes!.openSet({ threadId: "w/home", root, baseRef: "main" });
    expect((await workspaceBaseDiff(deps, set.id)).files.map((f) => f.path)).toEqual(["kept.txt"]);
  });
  it("answers the base diff from a 2 s cache", async () => {
    const set = await seeded();
    let clock = 0;
    deps.now = () => clock;
    const first = workspaceBaseDiff(deps, set.id);
    clock = 1000;
    expect(workspaceBaseDiff(deps, set.id)).toBe(first);
    clock = 2500;
    expect(workspaceBaseDiff(deps, set.id)).not.toBe(first);
  });
});
