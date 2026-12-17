import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HttpError } from "./http-error.js";
import { createWorkspaceApiState, type WorkspaceApiDeps } from "./workspace-api.js";
import { workspaceListing } from "./workspace-listing.js";

let base: string;
let root: string;
let deps: WorkspaceApiDeps;
let bus: EventEmitter;
let clock: number;
const g = (...a: string[]) => execFileSync("git", a, { cwd: root, stdio: "pipe" });
const put = (p: string, c: string | Buffer) => { mkdirSync(join(root, p, ".."), { recursive: true }); writeFileSync(join(root, p), c); };
const code = (p: Promise<unknown>) => p.then(() => "ok", (e) => (e instanceof HttpError ? e.code : String(e)));

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "wslist-"));
  root = join(base, "root");
  mkdirSync(root);
  g("init", "-q"); g("config", "user.email", "t@t"); g("config", "user.name", "t");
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
  put("new.ts", "n\nn\n");
  bus = new EventEmitter();
  clock = 1_000_000;
  deps = { changes: undefined, branches: { on: (_e: "update", fn: (r: string) => void) => { bus.on("update", fn); return () => bus.off("update", fn); } } as never, roots: () => [root], ownsThread: () => true, state: createWorkspaceApiState(), now: () => clock };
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

  it("refuses a dir that escapes the root or an unregistered root", async () => {
    expect(await code(workspaceListing(deps, root, "../"))).toBe("invalid_request");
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
});
