import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HttpError } from "../http-error.js";
import { createWorkspaceApiState, type WorkspaceApiDeps } from "./workspace-api.js";
import { workspaceListing } from "./workspace-listing.js";

let base: string;
let root: string;
let deps: WorkspaceApiDeps;
let bus: EventEmitter;
let clock: number;
const g = (...a: string[]) => execFileSync("git", a, { cwd: root, stdio: "pipe", env: { ...process.env, GIT_COMMITTER_DATE: date } });
let date = "2020-01-01T00:00:00Z";
const put = (p: string, c: string | Buffer) => {
  mkdirSync(join(root, p, ".."), { recursive: true });
  writeFileSync(join(root, p), c);
};
const code = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e) => (e instanceof HttpError ? e.code : String(e)),
  );

beforeEach(() => {
  date = "2020-01-01T00:00:00Z";
  base = mkdtempSync(join(tmpdir(), "wslist-"));
  root = join(base, "root");
  mkdirSync(root);
  g("init", "-q");
  g("config", "user.email", "t@t");
  g("config", "user.name", "t");
  put("a.txt", "1\n2\n3\n");
  put("src/x.ts", "a\nb\n");
  put("src/x.test.ts", "t1\nt2\nt3\n");
  put("src/deep/y.ts", "y\n");
  put("bin.dat", Buffer.from([1, 0, 2, 3]));
  put(".env", "SECRET=1\n");
  put(".gitignore", "ignored/\n");
  put("ignored/z.ts", "z\n");
  g("add", "-f", "a.txt", "src", "bin.dat", ".env", ".gitignore");
  g("commit", "-q", "-m", "init");
  date = "2021-01-01T00:00:00Z";
  put("a.txt", "x\n2\n3\n");
  g("commit", "-q", "-m", "edit a", "a.txt");
  put("new.ts", "n\nn\n");
  bus = new EventEmitter();
  clock = 1_000_000;
  deps = {
    changes: undefined,
    branches: {
      on: (_e: "update", fn: (r: string) => void) => {
        bus.on("update", fn);
        return () => bus.off("update", fn);
      },
    } as never,
    roots: () => [root],
    ownsThread: () => true,
    state: createWorkspaceApiState(),
    now: () => clock,
  };
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe("workspace listing", () => {
  it("lists immediate children with recursive totals, flags binary, includes untracked, omits ignored and denied", async () => {
    const r = await workspaceListing(deps, root, "");
    expect(r.files.map((f) => f.path)).toEqual([".gitignore", "a.txt", "bin.dat", "new.ts"]);
    expect(r.files.find((f) => f.path === "bin.dat")).toMatchObject({ lines: 0, binary: true });
    expect(r.files.find((f) => f.path === "a.txt")).toMatchObject({ lines: 3, testLines: 0 });
    expect(r.dirs).toMatchObject([{ path: "src", files: 3, lines: 6, testLines: 3 }]);
    expect(typeof r.dirs[0]!.lastChange).toBe("number");
    const sub = await workspaceListing(deps, root, "src");
    expect(sub.dirs.map((d) => d.path)).toEqual(["src/deep"]);
    expect(sub.files.map((f) => f.path)).toEqual(["src/x.test.ts", "src/x.ts"]);
  });

  it("reports last change from the commit time of each file's newest commit", async () => {
    const r = await workspaceListing(deps, root, "");
    expect(r.files.find((f) => f.path === "a.txt")!.lastChange).toBe(1609459200000);
    expect(r.files.find((f) => f.path === "bin.dat")!.lastChange).toBe(1577836800000);
  });

  it("lists a symlink as link:true with 0 lines and never reads its target", async () => {
    writeFileSync(join(base, "outside.txt"), "1\n2\n3\n4\n5\n");
    symlinkSync(join(base, "outside.txt"), join(root, "link.txt"));
    const f = (await workspaceListing(deps, root, "")).files.find((x) => x.path === "link.txt");
    expect(f).toMatchObject({ lines: 0, testLines: 0, link: true });
  });

  it("leaves a denied directory out of totals and refuses it as dir, with or without a slash", async () => {
    put(".wolfpack/keys/k", "k\n");
    put(".wolfpack/ok.ts", "o\n");
    const r = await workspaceListing(deps, root, "");
    expect(r.dirs.find((d) => d.path === ".wolfpack")).toMatchObject({ files: 1, lines: 1 });
    for (const d of [".git", ".git/", ".wolfpack/keys", ".wolfpack/keys/"]) expect(await code(workspaceListing(deps, root, d))).toBe("forbidden");
  });

  it("rejects a non-git root without leaking git output, and does not cache the failure", async () => {
    const plain = join(base, "plain");
    mkdirSync(plain);
    deps = { ...deps, roots: () => [root, plain] };
    const err = await workspaceListing(deps, plain, "").then(
      () => undefined,
      (e) => e as HttpError,
    );
    expect(err).toMatchObject({ code: "invalid_request", message: "not a git worktree root" });
    execFileSync("git", ["init", "-q"], { cwd: plain });
    writeFileSync(join(plain, "p.ts"), "p\n");
    expect((await workspaceListing(deps, plain, "")).files.map((x) => x.path)).toEqual(["p.ts"]);
  });

  it("does not reuse a truncated index through the unchanged-signature shortcut", async () => {
    deps.state.listing.maxFiles = 2;
    expect((await workspaceListing(deps, root, "")).truncated).toBe(true);
    deps.state.listing.maxFiles = 50_000;
    clock += 31_000;
    expect((await workspaceListing(deps, root, "")).truncated).toBeUndefined();
  });

  it("does not store a build that raced an invalidation", async () => {
    const first = workspaceListing(deps, root, "");
    while (deps.state.listing.building.size === 0) await new Promise((r) => setTimeout(r, 1));
    bus.emit("update", root);
    await first;
    put("later.ts", "l\n");
    expect((await workspaceListing(deps, root, "")).files.map((x) => x.path)).toContain("later.ts");
  });

  it("refuses a dir that escapes the root or an unregistered root", async () => {
    expect(await code(workspaceListing(deps, root, "../.."))).toBe("invalid_request");
    expect(await code(workspaceListing(deps, root, "src/../../x"))).toBe("invalid_request");
    expect(await code(workspaceListing(deps, base, ""))).toBe("forbidden");
  });

  it("reuses the index within 30 s and rebuilds after a branches event", async () => {
    await workspaceListing(deps, root, "");
    put("later.ts", "l\n");
    clock += 10_000;
    expect((await workspaceListing(deps, root, "")).files.map((f) => f.path)).not.toContain("later.ts");
    bus.emit("update", root);
    expect((await workspaceListing(deps, root, "")).files.map((f) => f.path)).toContain("later.ts");
  });

  it("returns an empty listing for a registered folder that sits inside a repo it does not own", async () => {
    const stray = join(root, "stray");
    mkdirSync(stray);
    writeFileSync(join(stray, "loose.txt"), "x\n");
    const r = await workspaceListing({ ...deps, roots: () => [stray] }, stray, "");
    expect(r).toEqual({ dir: "", dirs: [], files: [] });
  });
});
