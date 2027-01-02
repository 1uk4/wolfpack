import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startHubRefresh } from "./hub-refresh.js";
import { createRulesScope } from "./rules-scope.js";
import { WorkspaceInstructions, type InstructionsClient } from "./workspace-instructions.js";

let base = "";
const bases: string[] = [];
const at = (...p: string[]) => join(base, ...p);
const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: dir, stdio: "pipe" });

function repo(dir: string) {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "commit", "-q", "--allow-empty", "-m", "init");
}

const workspaceDir = (name: string) => {
  mkdirSync(at("root", name), { recursive: true });
  writeFileSync(at("root", name, "workspace.yaml"), `name: ${name}\n`);
};
const worktree = (main: string, to: string, branch: string) => git(main, "worktree", "add", "-q", "-b", branch, to);

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "rules-scope-"));
  bases.push(base);
  repo(at("root", "host", "repo"));
  writeFileSync(at("root", "host", "workspace.yaml"), "name: host\n");
  repo(at("checkouts", "second"));
  mkdirSync(at("root", "second"), { recursive: true });
  writeFileSync(at("root", "second", "workspace.yaml"), "name: second\n");
  git(at("checkouts", "second"), "worktree", "add", "-q", "-b", "a", at("root", "second", "wolf"));
  git(at("checkouts", "second"), "worktree", "add", "-q", "-b", "b", at("scratch", "second-copy"));
  git(at("root", "host", "repo"), "worktree", "add", "-q", "-b", "c", at("scratch", "host-copy"));
  repo(at("unrelated"));
  mkdirSync(at("home", "den", "sessions"), { recursive: true });
});
afterAll(() => {
  for (const b of bases) rmSync(b, { recursive: true, force: true });
});

const path = process.env.PATH;
afterEach(() => {
  process.env.PATH = path;
  vi.restoreAllMocks();
});
function wrapGit(script: string) {
  const real = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  mkdirSync(at("bin"), { recursive: true });
  writeFileSync(at("bin", "git"), `#!/bin/sh\n${script}\nexec "${real}" "$@"\n`);
  chmodSync(at("bin", "git"), 0o755);
  process.env.PATH = `${at("bin")}:${path}`;
}

const options = (wi: WorkspaceInstructions | undefined) => ({
  hostId: "host",
  hostDir: at("root", "host", "repo"),
  root: at("root"),
  wolfHome: at("home"),
  den: at("home", "den"),
  wolfName: "wolf",
  wi,
  watch: async (id: string) => void (await wi?.refresh(id)),
});

async function hostRules(answer: string | undefined) {
  const client: InstructionsClient = {
    workspaces: {
      instructionsList: async () => {
        if (answer) throw Object.assign(new Error("no"), { code: answer });
        return { instructions: null, standards: [] };
      },
    },
  };
  const wi = new WorkspaceInstructions({ client, cacheDir: mkdtempSync(join(base, "cache-")) });
  await wi.refresh("host");
  const s = createRulesScope(options(wi));
  await s.prepare(at("root", "host", "repo"));
  return s.of(at("root", "host", "repo")).rules;
}

async function scope(reads: "ok" | "down" | "forbidden") {
  const hub = { reads, edit: "" };
  const client: InstructionsClient = {
    workspaces: {
      instructionsList: async ({ path }) => {
        if (path.id !== "host" && hub.reads !== "ok") throw Object.assign(new Error("no"), { code: hub.reads });
        return { instructions: null, standards: [{ name: "rules", revision: 1, deleted: false, text: `rules of ${path.id}${hub.edit}` }] };
      },
    },
  };
  const wi = new WorkspaceInstructions({ client, cacheDir: mkdtempSync(join(base, "cache-")) });
  await wi.refresh("host");
  const s = createRulesScope(options(wi));
  const rules = async (...p: string[]) => {
    await s.prepare(at(...p));
    return s.of(at(...p)).rules;
  };
  return Object.assign(rules, { hub, wi });
}

describe("rules by working directory", () => {
  it("follows a checkout or worktree to its workspace, wherever it was created", async () => {
    const rules = await scope("ok");
    expect(await rules("checkouts", "second")).toBe("rules of second");
    expect(await rules("scratch", "second-copy")).toBe("rules of second");
    expect(await rules("scratch", "host-copy")).toBe("rules of host");
    expect(await rules("home", "den", "sessions")).toBe("rules of host");
    expect(await rules("unrelated")).toBeUndefined();
  });

  it.each(["down", "forbidden"] as const)("reports another workspace's rules as unread, not the host's, when the hub is %s", async (why) => {
    const rules = await scope(why);
    expect(await rules("checkouts", "second")).toBeNull();
  });

  it("asks when the repo of the wolf's own checkout also has a worktree in another workspace", async () => {
    worktree(at("root", "host", "repo"), at("root", "second", "host-repo"), "d");
    const rules = await scope("ok");
    expect(await rules("root", "second", "host-repo")).toBeNull();
  });

  it("asks when a worktree sits in one workspace and its main checkout in another", async () => {
    workspaceDir("third");
    repo(at("root", "third", "repo"));
    worktree(at("root", "third", "repo"), at("root", "second", "third-repo"), "d");
    const rules = await scope("ok");
    expect(await rules("root", "second", "third-repo")).toBeNull();
  });

  it("asks when a checkout's workspace.yaml names another workspace than the folder it is in", async () => {
    repo(at("root", "second", "named"));
    writeFileSync(at("root", "second", "named", "workspace.yaml"), "name: host\n");
    const rules = await scope("ok");
    expect(await rules("root", "second", "named")).toBeNull();
  });

  it("matches a separate clone to its workspace by origin, in any URL form", async () => {
    git(at("checkouts", "second"), "remote", "add", "origin", "git@code.example.com:team/second.git");
    const clone = (dir: string, origin?: string) => {
      repo(dir);
      if (origin) git(dir, "remote", "add", "origin", origin);
    };
    clone(at("scratch", "clone"), "ssh://git@code.example.com/team/second.git");
    expect(await (await scope("ok"))("scratch", "clone")).toBe("rules of second");
    clone(at("root", "host", "tmp", "b"), "https://code.example.com/team/second");
    clone(at("root", "host", "tmp", "own"));
    clone(at("root", "host", "tmp", "other"), "https://code.example.com/team/elsewhere.git");
    const rules = await scope("ok");
    expect(await rules("root", "host", "tmp", "b")).toBeNull();
    expect(await rules("root", "host", "tmp", "own")).toBe("rules of host");
    expect(await rules("root", "host", "tmp", "other")).toBe("rules of host");
  });

  it("asks when git cannot read the checkout, however deep the directory is", async () => {
    const deep = ["root", "second", "broken", "1", "2", "3", "4", "5", "6", "7", "8", "9"];
    mkdirSync(at(...deep), { recursive: true });
    writeFileSync(at("root", "second", "broken", ".git"), "gitdir: /nonexistent\n");
    const rules = await scope("ok");
    expect(await rules(...deep)).toBeNull();
  });

  it("drops the warning once the rules are readable, and a later hub drop leaves them unchanged", async () => {
    const rules = await scope("down");
    expect(await rules("checkouts", "second")).toBeNull();
    rules.hub.reads = "ok";
    await rules.wi.refresh("second");
    expect(await rules("checkouts", "second")).toBe("rules of second");
    rules.hub.reads = "down";
    await rules.wi.refresh("second");
    expect(await rules("checkouts", "second")).toBe("rules of second");
  });

  it("asks when git fails to read the origin of the directory worked in, and looks again soon after", async () => {
    repo(at("root", "host", "tmp", "broken-origin"));
    wrapGit(`case "$PWD $*" in *broken-origin\\ remote*) exit 1;; esac`);
    const rules = await scope("ok");
    expect(await rules("root", "host", "tmp", "broken-origin")).toBeNull();
    process.env.PATH = path;
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 6_000);
    expect(await rules("root", "host", "tmp", "broken-origin")).toBe("rules of host");
  });

  const clock = () => {
    const start = Date.now();
    const spy = vi.spyOn(Date, "now").mockReturnValue(start);
    return (minutes: number) => spy.mockReturnValue(start + minutes * 60_000);
  };
  const breakGit = (call: string) => wrapGit(`case "$PWD $*" in ${call}) exit 1;; esac`);

  it("keeps the workspace last found for a folder while lookups fail, for ten minutes, with its current rules", async () => {
    const minute = clock();
    const rules = await scope("ok");
    expect(await rules("checkouts", "second")).toBe("rules of second");
    breakGit("*checkouts/second\\ rev-parse*");
    minute(2);
    rules.hub.edit = ", edited";
    await rules.wi.refresh("second");
    expect(await rules("checkouts", "second")).toBe("rules of second, edited");
    minute(9.9);
    expect(await rules("checkouts", "second")).toBe("rules of second, edited");
    minute(10.1);
    expect(await rules("checkouts", "second")).toBeNull();
  });

  it("keeps it when a workspace.yaml cannot be read", async () => {
    const minute = clock();
    const rules = await scope("ok");
    expect(await rules("checkouts", "second")).toBe("rules of second");
    mkdirSync(at("checkouts", "second", "workspace.yaml"));
    minute(2);
    expect(await rules("checkouts", "second")).toBe("rules of second");
  });

  it("keeps it for a separate clone when its workspace's origin cannot be read", async () => {
    git(at("checkouts", "second"), "remote", "add", "origin", "git@code.example.com:team/second.git");
    repo(at("scratch", "clone"));
    git(at("scratch", "clone"), "remote", "add", "origin", "git@code.example.com:team/second.git");
    const minute = clock();
    const rules = await scope("ok");
    expect(await rules("scratch", "clone")).toBe("rules of second");
    breakGit("*second/wolf\\ remote*");
    minute(2);
    expect(await rules("scratch", "clone")).toBe("rules of second");
  });

  it("asks at once when a failed lookup still shows another workspace", async () => {
    repo(at("root", "second", "named"));
    const minute = clock();
    const rules = await scope("ok");
    expect(await rules("root", "second", "named")).toBe("rules of second");
    writeFileSync(at("root", "second", "named", "workspace.yaml"), "name: host\n");
    breakGit("*root/second/named\\ remote*");
    minute(2);
    expect(await rules("root", "second", "named")).toBeNull();
  });

  it("gives the rules to both of two spawns that arrive while the first fetch is out", async () => {
    let asked = false;
    const client: InstructionsClient = {
      workspaces: {
        instructionsList: async ({ path: p }) => {
          asked ||= p.id === "second";
          await new Promise((r) => setTimeout(r, p.id === "host" ? 0 : 200));
          return { instructions: null, standards: [{ name: "rules", revision: 1, deleted: false, text: `rules of ${p.id}` }] };
        },
      },
    };
    const wi = new WorkspaceInstructions({ client, cacheDir: mkdtempSync(join(base, "cache-")) });
    const hub = await startHubRefresh({ wi, packSkills: undefined, wsId: "host", hasHub: false, log: () => {} });
    const s = createRulesScope({ ...options(wi), watch: hub.watch });
    const first = s.section(at("checkouts", "second"));
    await vi.waitFor(() => expect(asked).toBe(true), { interval: 5 });
    const both = await Promise.all([first, s.section(at("scratch", "second-copy"))]);
    expect(both).toEqual([expect.stringContaining("rules of second"), expect.stringContaining("rules of second")]);
  });

  it("keeps two deliveries for one directory in the order they came", async () => {
    wrapGit(`case "$PWD $*" in *second-copy\\ rev-parse*) mkdir "${at("first")}" 2>/dev/null && sleep 1;; esac`);
    const s = createRulesScope(options(undefined));
    await s.prepare(at("unrelated"));
    const order: number[] = [];
    await Promise.all([1, 2].map((n) => s.prepare(at("scratch", "second-copy")).then(() => order.push(n))));
    expect(order).toEqual([1, 2]);
  });

  it.each(["down", "forbidden"])("asks when the host's own rules cannot be read (%s)", async (why) => {
    expect(await hostRules(why)).toBeNull();
  });

  it.each([
    ["the hub does not know the workspace or its documents", "not_found"],
    ["the workspace has no rules", undefined],
  ])("says nothing about the host's rules when %s", async (_, answer) => {
    expect(await hostRules(answer)).toBeUndefined();
  });

  it("says nothing about rules without a hub", async () => {
    const s = createRulesScope(options(undefined));
    await s.prepare(at("root", "host", "repo"));
    expect(s.of(at("root", "host", "repo")).rules).toBeUndefined();
  });
});
