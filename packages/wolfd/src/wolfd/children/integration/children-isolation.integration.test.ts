/**
 * Worktree isolation and the writer guard on a real wolf (startTestWolf) over a throwaway git repo (makeTempRepo):
 * defaults from the profile, the feature workspace and the thread's cwd move, a worktree per writer, explicit
 * overrides, no git outside a repo, the guard (refuse, release, restart).
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { makeTempRepo, setGitCommand, type TempRepo } from "@wolfpack/workspaces";
import { fauxAssistantMessage, fauxToolCall, type FauxResponseStep } from "../../testing/scripted-model.js";
import { startTestWolf, type TestWolf } from "../../testing/test-wolf.js";
import { readChildren } from "../../testing/child-registry.js";

let tw: TestWolf | undefined;
let repo: TempRepo | undefined;
const cleanups: Array<() => void> = [];
afterEach(async () => {
  await tw?.stop();
  tw = undefined;
  repo?.cleanup();
  repo = undefined;
  for (const c of cleanups.splice(0)) c();
});

const textOf = (c: unknown): string =>
  typeof c === "string" ? c : (c as Array<{ type: string; text?: string }>).map((b) => (b.type === "text" ? (b.text ?? "") : "")).join("");

/**
 * One scripted model for every conversation. Parent: `spawn <agent> [name=n] [iso=worktree|none]: <task>`, `pwd`,
 * `HOLD` (mid-turn until the gate opens). Child: `PWD` runs pwd, `SLOW` waits for the gate, else answers at once.
 */
function scripted(gate?: Promise<void>) {
  const toolResults: string[] = [];
  const parentSystems: string[] = [];
  const childSystems: string[] = [];
  const step: FauxResponseStep = async (ctx, options) => {
    const system = JSON.stringify(ctx.messages.filter((m) => m.role === "system"));
    const child = system.includes("You are the sub-agent");
    (child ? childSystems : parentSystems).push(system);
    // (a cwd move leaves a system message after the tool result)
    const last = [...ctx.messages].reverse().find((m) => m.role !== "system")!;
    const lastText = textOf(last.content);
    const tool = (name: string, args: Record<string, string>) => fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
    if (last.role === "toolResult") {
      toolResults.push(lastText);
      // `spawnpwd`: a bash call in the same turn, after the spawn (does the thread's new cwd reach it?)
      const user = [...ctx.messages].reverse().find((m) => m.role === "user");
      if (!child && last.toolName === "subagent" && user && textOf(user.content).startsWith("spawnpwd "))
        return tool("bash", { command: "pwd >> ../inflight.log; echo marker" });
      return fauxAssistantMessage(child ? `CHILD_DONE(${lastText.trim()})` : `ok:${last.toolName}`);
    }
    if (!child) {
      const m = /^spawn(?:pwd)? (\w+)((?: \w+=\S+)*): (.*)$/s.exec(lastText);
      if (m) {
        const opt = Object.fromEntries([...m[2].matchAll(/(\w+)=(\S+)/g)].map((x) => [x[1], x[2]]));
        return tool("subagent", { agent: m[1], task: m[3], ...(opt.name ? { name: opt.name } : {}), ...(opt.iso ? { isolation: opt.iso } : {}) });
      }
      const drop = /^drop (\w+)$/.exec(lastText);
      if (drop) return tool("subagent_stop", { name: drop[1]!, abandon: true } as never);
      const stop = /^stop (\w+)$/.exec(lastText);
      if (stop) return tool("subagent_stop", { name: stop[1] });
      const msg = /^message (\w+): (.*)$/s.exec(lastText);
      if (msg) return tool("subagent_message", { name: msg[1], message: msg[2] });
      if (lastText === "pwd") return tool("bash", { command: "pwd" });
      const merge = /^merge (\w+)$/.exec(lastText);
      if (merge) return tool("subagent_merge", { name: merge[1], action: "retry" });
      if (lastText === "HOLD") {
        await Promise.race([gate, new Promise<void>((r) => options?.signal?.addEventListener("abort", () => r()))]);
        return fauxAssistantMessage("held done");
      }
      return fauxAssistantMessage(`parent: ${lastText.slice(0, 40)}`);
    }
    if (lastText.includes("ASKUSER")) {
      const pages = [{ title: "Question", questions: [{ id: "answer", ask: "Which?", kind: "free", required: true }] }];
      return tool("ask", { pages } as never);
    }
    if (lastText.includes("WRITEFILE")) return tool("bash", { command: "echo kept > note.txt" });
    if (lastText.includes("PWD")) return tool("bash", { command: "pwd" });
    if (lastText.includes("COMMITFILE")) return tool("bash", { command: "echo kept > c.txt && git add c.txt && git commit -qm c" });
    if (lastText.includes("SLOW")) {
      await Promise.race([gate, new Promise<void>((r) => options?.signal?.addEventListener("abort", () => r()))]);
      return fauxAssistantMessage("slow done");
    }
    return fauxAssistantMessage(`CHILD_RESULT(${lastText.slice(0, 30)})`);
  };
  return { step, toolResults, parentSystems, childSystems };
}

const agentFile = (name: string, tools: string) =>
  `---\nname: ${name}\ndescription: scripted ${name}\nmodel: fast\ntools: ${tools}\n---\n\nYou are a test agent.\n`;

async function boot(opts: { gate?: Promise<void>; repo?: TempRepo | null; root?: string; yaml?: string; workspaceFile?: (r: TempRepo) => string } = {}) {
  const r = opts.repo === undefined ? (repo = makeTempRepo("demo")) : opts.repo;
  if (r && opts.workspaceFile) writeFileSync(join(r.dir, "workspace.yaml"), opts.workspaceFile(r));
  const s = scripted(opts.gate);
  const w = await startTestWolf({
    script: Array.from({ length: 60 }, () => s.step),
    ...(opts.root ? { root: opts.root } : {}),
    ...(r ? { workspace: r.dir, yaml: opts.yaml ?? `worktree:\n  root: ${r.root}\n` } : {}),
  });
  const dir = join(w.root, "agent", "agents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "writer.md"), agentFile("writer", "read, write, bash"));
  writeFileSync(join(dir, "reader.md"), agentFile("reader", "read, grep"));
  writeFileSync(join(dir, "declared.md"), agentFile("declared", "read, bash").replace("model: fast", "model: fast\nisolation: none"));
  tw = w;
  return { w, s };
}

const say = async (w: TestWolf, text: string, id = w.home) => {
  await w.client.submit(id, text, { whenBusy: "reject" });
  for await (const _ of w.client.watchTurn(id));
};
const kids = (w: TestWolf, parent = w.home) => w.client.listChildren!(parent);
const settled = (w: TestWolf, n: number, parent = w.home) =>
  vi.waitFor(
    async () => {
      const k = await kids(w, parent);
      expect(k).toHaveLength(n);
      expect(k.every((c) => c.state === "done")).toBe(true);
    },
    { timeout: 8000 },
  );
const regOf = (w: TestWolf): { children: Array<Record<string, any>> } => ({ children: readChildren(w.wolf.config.den) as never });

// A clean, merged child's worktree is removed at settle: rec.workspace moves to rec.workspaceCleaned in one step, so read either.
const wsOf = (rec: Record<string, any>): { path: string; branch: string } => rec.workspace ?? rec.workspaceCleaned;
const threadsOf = (w: TestWolf): { threads: Array<Record<string, any>> } => JSON.parse(readFileSync(join(w.wolf.config.den, "wolfd", "threads.json"), "utf8"));
/** The child's ledger text: the cleanup writes "kept: <why>" or "removed the finished worktree" there once it has decided. */
const ledgerOf = (w: TestWolf, id: string): string => {
  try {
    return readFileSync(join(w.wolf.config.den, "wolfd", "ledgers", `${id.replace(/[^A-Za-z0-9_-]/g, "_")}.jsonl`), "utf8");
  } catch {
    return "";
  }
};
const branches = (r: TempRepo) => r.git(["branch", "--format=%(refname:short)"]).split("\n").sort();
const real = (p: string) => realpathSync.native(p);
const FEATURE = "work-wolfpack-feat0001";
/** Slug: the last 7 of the work id, then the thread title (the id itself, with no Work API) cut to 30. */
const FEATURE_BRANCH = "feat/eat0001-work-wolfpack-feat0001";
const openFeature = async (w: TestWolf) => (await w.client.createThread!("testwolf", { kind: "feature", workItemId: FEATURE })).id;

it("a sub-agent's instructions name the folder its tools start in: in a worktree, in an existing folder and when resumed", async () => {
  const { w, s } = await boot();
  const told = async (words: string, runs: number) => {
    const before = s.childSystems.length;
    await say(w, words);
    await vi.waitFor(() => expect(s.toolResults.filter((t) => t.startsWith("CHILD") || t.startsWith("/"))).toHaveLength(runs), { timeout: 8000 });
    await settled(w, Math.min(runs, 2));
    const folder = s.toolResults
      .filter((t) => t.startsWith("/"))
      .at(-1)!
      .trim();
    expect(s.childSystems.slice(before).at(-1)).toContain(`Your working directory is ${folder}.`);
    return folder;
  };
  const own = await told("spawn writer: PWD", 1);
  expect(own).not.toBe(repo!.dir);
  expect(await told("spawn declared: PWD", 2)).toBe(repo!.dir);
  expect(await told("message writer: PWD", 3)).toBe(own);
}, 30000);

describe("finished worktree cleanup (work-wolfpack-JqkTCRM)", () => {
  it("a drain waits for a merge in progress", async () => {
    const bin = mkdtempSync(join(tmpdir(), "git-slow-"));
    const realGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
    const [armed, reached, go] = ["armed", "reached", "go"].map((n) => join(bin, n));
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh\ncase "$*" in *"rev-list --count"*) if [ -e ${armed} ]; then : > ${reached}; i=0; while [ ! -e ${go} ] && [ $i -lt 300 ]; do sleep 0.1; i=$((i+1)); done; fi;; esac\nexec ${realGit} "$@"\n`,
    );
    chmodSync(join(bin, "git"), 0o755);
    const prev = setGitCommand(join(bin, "git"));
    cleanups.push(() => {
      setGitCommand(prev);
      rmSync(bin, { recursive: true, force: true });
    });
    const { w } = await boot();
    const feature = await openFeature(w);
    await say(w, "spawn writer name=landing: COMMITFILE", feature);
    await settled(w, 1, feature);
    await vi.waitFor(() => expect(ledgerOf(w, regOf(w).children[0].id)).toContain("kept: 1 commit(s) not merged"), { timeout: 8000 });
    writeFileSync(armed, "");
    await w.client.submit(feature, "merge landing", { whenBusy: "reject" });
    await vi.waitFor(() => expect(existsSync(reached)).toBe(true), { timeout: 8000 });
    const drain = async (method: string, body?: unknown) =>
      (await fetch(`${w.url}/v1/wolves/testwolf/drain`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();
    const during = await drain("PUT", { id: "d1", hold: "all", leaseSeconds: 60 });
    expect(during.state).toBe("waiting");
    expect(during.waiting).toContainEqual({ kind: "tool", what: "merge", title: "landing", subagent: true });
    writeFileSync(go, "");
    await vi.waitFor(async () => expect((await drain("GET")).state).toBe("drained"), { timeout: 8000 });
  });

  it("a resume sent while the settle cleanup is still reading git keeps the child's work: the cleanup yields, nothing is removed under a live child", async () => {
    const bin = mkdtempSync(join(tmpdir(), "git-slow-"));
    const realGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
    // status inside a child worktree answers only once the test has sent the resume (a marker file, with a 30 s cap), so the cleanup is still deciding when it arrives, however slow the host is
    const marker = join(bin, "resumed");
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh\nout=$(${realGit} "$@"; echo "~$?")\ncode=\${out##*~}; out=\${out%~*}\ncase "$1:$PWD" in status:*feat-home--*) i=0; while [ ! -e ${marker} ] && [ $i -lt 300 ]; do sleep 0.1; i=$((i+1)); done;; esac\nprintf '%s' "$out"; exit $code\n`,
    );
    chmodSync(join(bin, "git"), 0o755);
    const prev = setGitCommand(join(bin, "git"));
    cleanups.push(() => {
      setGitCommand(prev);
      rmSync(bin, { recursive: true, force: true });
    });
    const { w } = await boot();
    await say(w, "spawn writer name=quiet: answer at once");
    await settled(w, 1);
    const sub = (w.wolf.server as unknown as { subagents: { message(c: string, n: string, m: string): Promise<{ text: string; isError?: boolean }> } })
      .subagents;
    const sent = sub.message(String(w.wolf.conversation.id), "quiet", "continue WRITEFILE");
    writeFileSync(marker, "");
    const out = await sent;
    expect(out.isError).toBeFalsy();
    // the resumed run's cleanup has decided: it logs why the worktree stays
    const id = regOf(w).children[0].id;
    await vi.waitFor(() => expect(ledgerOf(w, id)).toContain("kept: uncommitted changes"), { timeout: 10000 });
    const r = regOf(w).children[0];
    expect(r.state).toBe("done");
    expect(r.workspace?.path).toBeDefined(); // kept: it has an uncommitted file
    expect(readFileSync(join(r.workspace.path, "note.txt"), "utf8")).toBe("kept\n");
  });

  it("a worktree holding an ignored file that is not a disposable build dir (.env) is kept at settle", async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const { w } = await boot({ gate });
    await say(w, "spawn writer name=envy: SLOW hold");
    await vi.waitFor(() => expect(regOf(w).children[0]?.workspace?.path).toBeDefined());
    const path = regOf(w).children[0].workspace.path;
    writeFileSync(join(repo!.dir, ".git", "info", "exclude"), ".env\n");
    writeFileSync(join(path, ".env"), "SECRET=1");
    open();
    await settled(w, 1);
    const rec = regOf(w).children[0];
    await vi.waitFor(() => expect(ledgerOf(w, rec.id)).toContain("kept: ignored file .env"), { timeout: 10000 });
    expect(regOf(w).children[0].workspace?.path).toBe(path);
    expect(regOf(w).children[0].workspaceCleaned).toBeUndefined();
    expect(readFileSync(join(path, ".env"), "utf8")).toBe("SECRET=1");
  });

  it("two resumes sent together to a cleaned-up child share one recreated worktree, and neither fails", async () => {
    const { w } = await boot();
    await say(w, "spawn writer name=twin: answer at once");
    await settled(w, 1);
    await vi.waitFor(() => expect(regOf(w).children[0].workspaceCleaned).toBeDefined(), { timeout: 8000 });
    const path = regOf(w).children[0].workspaceCleaned.path;
    const sub = (w.wolf.server as unknown as { subagents: { message(c: string, n: string, m: string): Promise<{ text: string; isError?: boolean }> } })
      .subagents;
    const conv = String(w.wolf.conversation.id);
    const outs = await Promise.all([sub.message(conv, "twin", "again one"), sub.message(conv, "twin", "again two")]);
    expect(outs.map((o) => o.isError)).toEqual([undefined, undefined]);
    await vi.waitFor(() => expect(regOf(w).children[0].workspace?.path).toBe(path), { timeout: 8000 });
    expect(
      repo!
        .git(["worktree", "list"])
        .split("\n")
        .filter((l) => l.includes("feat-home--twin")),
    ).toHaveLength(1);
  });

  it("when the branch cannot be deleted after the worktree is removed (checked out in another worktree), the child still resumes in a recreated tree", async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const { w } = await boot({ gate });
    await say(w, "spawn writer name=pinned: SLOW hold");
    await vi.waitFor(() => expect(regOf(w).children[0]?.workspace?.path).toBeDefined());
    const { path, branch } = regOf(w).children[0].workspace;
    const other = join(real(repo!.root), "other-checkout");
    repo!.git(["worktree", "add", "-f", other, branch]); // the same branch checked out a second time: `branch -D` must fail
    open();
    await settled(w, 1);
    await vi.waitFor(() => expect(regOf(w).children[0].workspaceCleaned?.path).toBe(path), { timeout: 8000 });
    const rec = regOf(w).children[0];
    expect(rec.workspace).toBeUndefined();
    expect(existsSync(path)).toBe(false);
    expect(branches(repo!)).toContain(branch); // kept: only a warning
    const sub = (w.wolf.server as unknown as { subagents: { message(c: string, n: string, m: string): Promise<{ text: string; isError?: boolean }> } })
      .subagents;
    const conv = String(w.wolf.conversation.id);
    const refused = await sub.message(conv, "pinned", "continue");
    expect(refused.isError).toBe(true); // the branch is still checked out in the other worktree: a clear refusal, the record stays resumable
    expect(refused.text).toMatch(/could not be recreated/);
    expect(regOf(w).children[0].workspaceCleaned?.path).toBe(path);
    repo!.git(["worktree", "remove", other]);
    expect((await sub.message(conv, "pinned", "continue")).isError).toBeFalsy();
    await vi.waitFor(() => expect(regOf(w).children[0].workspace?.path).toBe(path), { timeout: 8000 });
    expect(existsSync(path)).toBe(true);
  });

  it("a resume after the worktree folder was pruned by hand recreates it like an auto-cleaned one", async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const { w } = await boot({ gate });
    await say(w, "spawn writer name=pruned: SLOW hold");
    await vi.waitFor(() => expect(regOf(w).children[0]?.workspace?.path).toBeDefined());
    const { path, branch } = regOf(w).children[0].workspace;
    writeFileSync(join(repo!.dir, ".git", "info", "exclude"), ".env\n");
    writeFileSync(join(path, ".env"), "SECRET=1"); // keeps the worktree at settle
    open();
    await settled(w, 1);
    await vi.waitFor(() => expect(ledgerOf(w, regOf(w).children[0].id)).toContain("kept: ignored file .env"), { timeout: 10000 });
    rmSync(path, { recursive: true, force: true });
    repo!.git(["worktree", "prune"]); // the owner's manual prune: folder and worktree record gone, branch left
    const sub = (w.wolf.server as unknown as { subagents: { message(c: string, n: string, m: string): Promise<{ text: string; isError?: boolean }> } })
      .subagents;
    expect((await sub.message(String(w.wolf.conversation.id), "pruned", "continue")).isError).toBeFalsy();
    await vi.waitFor(() => expect(regOf(w).children[0].workspace?.path).toBe(path), { timeout: 8000 });
    expect(existsSync(path)).toBe(true);
    expect(branches(repo!)).toContain(branch);
  });

  it("a done child with a clean tree and no commits loses its worktree and branch at settle, and a resume recreates them", async () => {
    const { w } = await boot();
    await say(w, "spawn writer name=quiet: answer at once");
    await settled(w, 1);
    await vi.waitFor(() => expect(regOf(w).children[0].workspaceCleaned).toBeDefined(), { timeout: 8000 });
    const [rec] = regOf(w).children;
    const { path, branch } = rec.workspaceCleaned;
    expect(rec.workspace).toBeUndefined();
    expect(existsSync(path)).toBe(false);
    expect(branches(repo!)).not.toContain(branch);

    const sub = (w.wolf.server as unknown as { subagents: { message(c: string, n: string, m: string): Promise<{ text: string; isError?: boolean }> } })
      .subagents;
    const out = await sub.message(String(w.wolf.conversation.id), "quiet", "continue");
    expect(out.isError).toBeFalsy();
    await vi.waitFor(
      () => {
        const r = regOf(w).children[0];
        expect(r.workspace.path).toBe(path);
        expect(r.workspaceCleaned).toBeUndefined();
      },
      { timeout: 8000 },
    );
    expect(existsSync(path)).toBe(true);
    expect(branches(repo!)).toContain(branch);
  });
});

describe("a merge retry with the child's folder gone", () => {
  it("names the command that restores it, which works for a path with a space and a quote", async () => {
    const r = (repo = makeTempRepo("demo"));
    const { w } = await boot({ repo: r, yaml: `worktree:\n  root: ${JSON.stringify(join(r.base, "it's here"))}\n` });
    const feature = await openFeature(w);
    await say(w, "spawn writer name=landing: COMMITFILE", feature);
    await settled(w, 1, feature);
    await vi.waitFor(() => expect(ledgerOf(w, regOf(w).children[0].id)).toContain("kept: 1 commit(s) not merged"), { timeout: 8000 });
    const { path } = wsOf(regOf(w).children[0]);
    expect(path).toContain("it's here");
    rmSync(path, { recursive: true, force: true });
    const sub = (w.wolf.server as unknown as { subagents: { mergeByName(c: string, n: string, a: string): Promise<{ text: string }> } }).subagents;
    const caller = String(threadsOf(w).threads[0].conversationId);
    const info = (w.wolf.server as unknown as { subagents: { abandonInfo(c: string, n: string): Promise<object> } }).subagents;
    expect(await info.abandonInfo(caller, "landing")).toMatchObject({ unmerged: 1, dirty: undefined });
    const { text } = await sub.mergeByName(caller, "landing", "retry");
    expect(text).toContain(`the worktree folder ${path} is missing`);
    execFileSync("sh", ["-c", /^ *(git -C .*)$/m.exec(text)![1]]);
    expect(readFileSync(join(path, "c.txt"), "utf8")).toBe("kept\n");
    expect((await sub.mergeByName(caller, "landing", "retry")).text).toMatch(/^Merged /);
  });
});

describe("the copy kept by an abandon", () => {
  it("comes back byte for byte with the printed command, except ignored files", async () => {
    const { w } = await boot();
    await say(w, "spawn writer name=a: COMMITFILE");
    await settled(w, 1);
    await vi.waitFor(() => expect(ledgerOf(w, regOf(w).children[0].id)).toContain("kept: 1 commit(s) not merged"), { timeout: 8000 });
    const { path } = wsOf(regOf(w).children[0]);
    const files = { "c.txt": "unsaved edit\r\n", "new file.txt": "untracked\n\u0000", "forced.log": "force-added" };
    for (const [name, text] of Object.entries({ ...files, "skipped.log": "ignored", ".gitignore": "*.log\n" })) writeFileSync(join(path, name), text);
    repo!.git(["add", "-f", "forced.log"], path);
    const sub = (w.wolf.server as unknown as { subagents: { mergeByName(c: string, n: string, a: string, y: boolean): Promise<{ text: string }> } }).subagents;
    const { text } = await sub.mergeByName(String(w.wolf.conversation.id), "a", "abandon", true);
    expect(text).toContain("Unsaved files come back as a commit");
    expect(text).toContain("Ignored files are not in it");
    execFileSync("sh", ["-c", /^ *(git -C .*)$/m.exec(text)![1]]);
    const restored = repo!.git(["branch", "--list", "restore-a-*", "--format=%(refname:short)"]);
    for (const [name, content] of Object.entries(files))
      expect(execFileSync("git", ["show", `${restored}:${name}`], { cwd: repo!.dir, encoding: "utf8" })).toBe(content);
    expect(repo!.git(["ls-tree", "--name-only", restored]).split("\n")).not.toContain("skipped.log");
  });

  it("a refused copy during a failed spawn keeps the original error and logs the leftover folder", async () => {
    const { w, s } = await boot();
    const errors: string[] = [];
    const { ctx } = (
      w.wolf.server as unknown as {
        subagents: { ctx: { port: { onError(e: Error): void }; opts: { createOwned: () => Promise<never> } } };
      }
    ).subagents;
    ctx.port.onError = (e) => void errors.push(e.message);
    let leftover = "";
    ctx.opts.createOwned = async () => {
      leftover = repo!.git(["worktree", "list", "--porcelain"]).split("\n\n")[1].split("\n")[0].slice("worktree ".length);
      const inner = join(leftover, "inner");
      mkdirSync(inner);
      repo!.git(["init", "-q"], inner);
      repo!.git(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "x"], inner);
      throw new Error("boom");
    };
    await say(w, "spawn writer name=a: x");
    expect(s.toolResults.at(-1)).toContain("Could not start the sub-agent: boom");
    expect(errors.join("\n")).toContain(`leftover worktree ${leftover} was not removed: nothing was deleted`);
    expect(existsSync(leftover)).toBe(true);
  });
});

describe("an abandon of a sub-agent that may still be in use", () => {
  type Manager = {
    mergeByName(c: string, n: string, a: string, y: boolean): Promise<{ text: string; isError?: boolean }>;
    ctx: {
      records: Array<{ state: string }>;
      resumeIntent: Map<string, number>;
      starting: Map<string, symbol>;
      merging: Set<string>;
      guard: { acquire(path: string, id: string): void; releaseAll(id: string): void };
    };
    stopByName(c: string, n: string): Promise<unknown>;
  };
  const managerOf = (w: TestWolf) => (w.wolf.server as unknown as { subagents: Manager }).subagents;
  const abandon = (w: TestWolf) => managerOf(w).mergeByName(String(w.wolf.conversation.id), "a", "abandon", true);

  function pausingGit(pattern: string) {
    const bin = mkdtempSync(join(tmpdir(), "git-pause-"));
    const realGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
    const [reached, go] = [join(bin, "reached"), join(bin, "go")];
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh\ncase "$*" in *"${pattern}"*) : > ${reached}; i=0; while [ ! -e ${go} ] && [ $i -lt 300 ]; do sleep 0.1; i=$((i+1)); done;; esac\nexec ${realGit} "$@"\n`,
    );
    chmodSync(join(bin, "git"), 0o755);
    const prev = setGitCommand(join(bin, "git"));
    cleanups.push(() => {
      setGitCommand(prev);
      rmSync(bin, { recursive: true, force: true });
    });
    return {
      reached: () => vi.waitFor(() => expect(existsSync(reached)).toBe(true), { timeout: 8000 }),
      go: () => writeFileSync(go, ""),
    };
  }

  async function kept() {
    const { w, s } = await boot();
    await say(w, "spawn writer name=a: COMMITFILE");
    await settled(w, 1);
    await vi.waitFor(() => expect(ledgerOf(w, regOf(w).children[0].id)).toContain("kept: 1 commit(s) not merged"), { timeout: 8000 });
    const rec = regOf(w).children[0];
    return { w, s, id: String(rec.id), path: wsOf(rec).path };
  }

  it("deletes nothing while it is active, starting, merging, resuming or its worktree is held", async () => {
    const { w, id, path } = await kept();
    const { ctx } = managerOf(w);
    const busy: Array<[() => void, () => void, string]> = [
      [() => (ctx.records[0]!.state = "running"), () => (ctx.records[0]!.state = "done"), "still running"],
      [() => ctx.starting.set(id, Symbol()), () => ctx.starting.delete(id), "being started or resumed"],
      [() => ctx.resumeIntent.set(id, 1), () => ctx.resumeIntent.delete(id), "being started or resumed"],
      [() => ctx.merging.add(id), () => ctx.merging.delete(id), "a merge of it is running"],
      [() => ctx.guard.acquire(path, "someone"), () => ctx.guard.releaseAll("someone"), "is working in"],
    ];
    for (const [on, off, why] of busy) {
      on();
      const res = await abandon(w);
      expect(res.isError).toBe(true);
      expect(res.text).toContain(why);
      expect(existsSync(path)).toBe(true);
      off();
    }
    expect(ctx.merging.has(id)).toBe(false);
  });

  it("deletes nothing when a resume begins while the copy is made", async () => {
    const { w, id, path } = await kept();
    const git = pausingGit("update-ref refs/wolfpack/abandoned");
    const result = abandon(w);
    await git.reached();
    managerOf(w).ctx.resumeIntent.set(id, 1);
    git.go();
    const res = await result;
    expect(res.text).toContain("being started or resumed");
    expect(res.text).toContain("the copy is at refs/wolfpack/abandoned/");
    expect(existsSync(path)).toBe(true);
    expect(managerOf(w).ctx.merging.has(id)).toBe(false);
  });

  it("waits for the finish clean-up that is removing the worktree, and then succeeds", async () => {
    const git = pausingGit("worktree remove");
    const { w } = await boot();
    await say(w, "spawn writer name=a: answer at once");
    await git.reached();
    const result = abandon(w);
    git.go();
    const res = await result;
    expect(res.isError).toBeUndefined();
    expect(res.text).toContain("Unsaved files can't be checked");
    expect(regOf(w).children[0].workspaceCleaned).toBeUndefined();
  });

  it("leaves a child that refuses messages and whose old cards are closed", async () => {
    const { w, s } = await boot();
    await say(w, "spawn writer name=a: ASKUSER");
    await vi.waitFor(async () => expect((await kids(w))[0]?.state).toBe("waiting"), { timeout: 8000 });
    const [{ id }] = await kids(w);
    await managerOf(w).stopByName(String(w.wolf.conversation.id), "a");
    const [card] = (await w.client.getThread(id)).pendingCards!;
    expect((await abandon(w)).isError).toBeUndefined();
    const answered = w.client.v1.threads.answerCard({ path: { id, callId: card!.callId }, body: { answers: { answer: { value: "main" } } } });
    await expect(answered).rejects.toThrow(/card/);
    await say(w, "message a: carry on");
    expect(s.toolResults.at(-1)).toContain("cannot be resumed");
    expect((await kids(w))[0]!.state).toBe("stopped");
  });

  it("a yes refused because the worktree is held is used up: the next call asks again", async () => {
    const { w, s, path } = await kept();
    const { ctx } = managerOf(w);
    await say(w, "drop a");
    const [card] = (await w.client.getThread(w.home)).pendingCards!;
    await w.client.v1.threads.answerCard({ path: { id: w.home, callId: card!.callId }, body: { answers: { confirm: { value: true } } } });
    await vi.waitFor(async () => expect((await w.client.getThread(w.home)).status).not.toBe("busy"), { timeout: 8000 });
    ctx.guard.acquire(path, "someone");
    await say(w, "drop a");
    expect(s.toolResults.at(-1)).toMatch(/^Abandon of \S+ acted on\.\nNot abandoned: /);
    ctx.guard.releaseAll("someone");
    await say(w, "drop a");
    // (a new card ends the turn, so it shows on the thread rather than as a result the model reads)
    await vi.waitFor(async () => expect((await w.client.getThread(w.home)).pendingCards).toHaveLength(1), { timeout: 8000 });
    expect(existsSync(path)).toBe(true);
  });
});

describe("defaults and overrides", () => {
  it("a writer from home gets a worktree on a branch cut from the repo's HEAD; a read-only profile stays in place", async () => {
    const { w } = await boot();
    const head = repo!.git(["rev-parse", "HEAD"]);
    await say(w, "spawn writer: PWD please");
    await settled(w, 1);
    const [rec0] = regOf(w).children;
    const rec: Record<string, any> = { ...rec0, workspace: rec0.workspace ?? rec0.workspaceCleaned }; // (a clean finished child's worktree is already removed)
    expect(rec.isolation).toBe("worktree");
    expect(wsOf(rec).branch).toMatch(/^feat\/home--writer-[0-9a-f]{8}$/);
    expect(wsOf(rec).path).toBe(join(real(repo!.root), "demo", wsOf(rec).branch.replace("/", "-")));
    expect(rec.cwd).toBe(rec.workspace.path);
    expect(rec.base).toBe(head);
    expect((await w.client.getThread((await kids(w))[0].id)).messages.map((m) => m.text).join("\n")).toContain(`CHILD_DONE(${rec.workspace.path})`);

    await say(w, "spawn reader: look");
    await settled(w, 2);
    const reader = regOf(w).children.find((c) => c.agent === "reader")!;
    expect(reader).toMatchObject({ isolation: "none", cwd: repo!.dir });
    expect(reader.workspace).toBeUndefined();
    expect(reader.guardDir).toBeUndefined();
    await vi.waitFor(() => expect(branches(repo!).filter((b) => b.startsWith("feat/"))).toEqual([]), { timeout: 8000 }); // the clean, commit-free child's branch is removed at settle
  });

  it("explicit isolation wins over the profile: worktree for a reader, none for a writer; a profile's own isolation counts", async () => {
    const { w } = await boot();
    await say(w, "spawn reader name=r1 iso=worktree: look");
    await settled(w, 1);
    await say(w, "spawn writer name=w1 iso=none: write");
    await settled(w, 2);
    await say(w, "spawn declared name=d1: declared none"); // profile: isolation none, tools include bash
    await settled(w, 3);
    const by = Object.fromEntries(regOf(w).children.map((c) => [c.name, c]));
    expect(by.r1.isolation).toBe("worktree");
    expect((by.r1.workspace ?? by.r1.workspaceCleaned).path).toContain(join(real(repo!.root), "demo"));
    expect(by.w1).toMatchObject({ isolation: "none", cwd: repo!.dir });
    expect(by.d1).toMatchObject({ isolation: "none", cwd: repo!.dir });
  });

  it("watching the main checkout never takes git's optional index lock, so it cannot write into the repo's .git while a test or owner removes or edits it (work-wolfpack-TPxnvKK)", async () => {
    const bin = mkdtempSync(join(tmpdir(), "git-shim-"));
    const log = join(bin, "calls.log");
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh\necho "$1 [$GIT_OPTIONAL_LOCKS] $PWD" >> ${log}\nexec ${execFileSync("which", ["git"], { encoding: "utf8" }).trim()} "$@"\n`,
    );
    chmodSync(join(bin, "git"), 0o755);
    const prev = setGitCommand(join(bin, "git"));
    cleanups.push(() => {
      setGitCommand(prev);
      rmSync(bin, { recursive: true, force: true });
    });
    const { w } = await boot();
    await say(w, "spawn writer name=a: PWD please");
    await settled(w, 1);
    const mainStatus = readFileSync(log, "utf8")
      .split("\n")
      .filter((l) => l.startsWith("status ") && l.endsWith(` ${real(repo!.dir)}`));
    expect(mainStatus.length).toBeGreaterThan(0);
    expect(mainStatus.every((l) => l.startsWith("status [0] "))).toBe(true);
  });

  it("outside git no git runs at all, whatever the profile or request says", async () => {
    const bin = mkdtempSync(join(tmpdir(), "git-shim-"));
    const log = join(bin, "calls.log");
    writeFileSync(join(bin, "git"), `#!/bin/sh\necho "$@" >> ${log}\nexec ${execFileSync("which", ["git"], { encoding: "utf8" }).trim()} "$@"\n`);
    chmodSync(join(bin, "git"), 0o755);
    const prev = setGitCommand(join(bin, "git"));
    cleanups.push(() => {
      setGitCommand(prev);
      rmSync(bin, { recursive: true, force: true });
    });
    const { w } = await boot({ repo: null });
    await say(w, "spawn writer name=a: one");
    await say(w, "spawn writer name=b iso=worktree: two");
    await say(w, "spawn writer name=c iso=none: three"); // no guard outside git: all three run
    await settled(w, 3);
    const recs = regOf(w).children;
    expect(recs.map((c) => c.isolation)).toEqual(["none", "none", "none"]);
    expect(recs.every((c) => c.cwd === join(w.root, "work") && !c.workspace && !c.guardDir)).toBe(true);
    expect(existsSync(log)).toBe(false);
    expect(existsSync(join(w.root, "workspaces"))).toBe(false);
    const feature = await openFeature(w);
    await say(w, "spawn writer name=f: in a feature", feature);
    await settled(w, 1, feature);
    expect(existsSync(log)).toBe(false);
    expect(threadsOf(w).threads[0].workspace).toBeUndefined();
  });
});

describe("workspace.yaml", () => {
  const SHAPE =
    "kinds:\n  - { name: epic, role: deliverable }\n  - { name: chore, role: unit, parents: [epic] }\nstages:\n  - { name: todo, phase: open }\n  - { name: finished, phase: done }\n  - { name: dropped, phase: closed }\n";
  it("takes the worktrees root from adapter.config, with no workspaces block in wolf.yaml", async () => {
    const { w } = await boot({ yaml: "", workspaceFile: (r) => `version: 1\nname: alpha\nadapter: { kind: git, config: { worktrees: ${r.root} } }\n${SHAPE}` });
    await say(w, "spawn writer: PWD please");
    await settled(w, 1);
    const [rec] = regOf(w).children;
    expect(rec.isolation).toBe("worktree");
    expect(wsOf(rec).path).toBe(join(real(repo!.root), "demo", wsOf(rec).branch.replace("/", "-")));
  });
  it("a folder adapter has no isolate capability: a writer asked for a worktree runs in place with no branch or guard", async () => {
    const { w } = await boot({ yaml: "", workspaceFile: () => `version: 1\nname: alpha\nadapter: { kind: folder }\n${SHAPE}` });
    await say(w, "spawn writer name=a iso=worktree: one");
    await say(w, "spawn writer name=b: two");
    await settled(w, 2);
    const recs = regOf(w).children;
    expect(recs.map((c) => c.isolation)).toEqual(["none", "none"]);
    expect(recs.every((c) => c.cwd.endsWith(join("workspaces", "alpha")) && !c.workspace && !c.guardDir)).toBe(true);
    expect(branches(repo!).filter((b) => b.startsWith("feat/"))).toEqual([]);
  });

  it("a feature thread in a folder workspace never gets a worktree or branch, even when the folder sits in a git repo", async () => {
    const { w } = await boot({ yaml: "", workspaceFile: () => `version: 1\nname: alpha\nadapter: { kind: folder }\n${SHAPE}` });
    const feature = await openFeature(w);
    await say(w, "spawn writer name=alpha: PWD", feature);
    await settled(w, 1, feature);
    expect(threadsOf(w).threads[0].workspace).toBeUndefined();
    expect(branches(repo!).filter((b) => b.startsWith("feat/"))).toEqual([]);
  });
});

describe("feature threads", () => {
  it("the first writing spawn creates feat/<slug> with a worktree, saves it on the thread and moves the thread's cwd; children branch from it", async () => {
    const { w, s } = await boot();
    const feature = await openFeature(w);
    const head = repo!.git(["rev-parse", "HEAD"]);
    await say(w, "spawn reader: read only first", feature);
    await settled(w, 1, feature);
    expect(threadsOf(w).threads[0].workspace).toBeUndefined(); // a read-only spawn does not create it
    expect(branches(repo!)).toEqual(["main"]);

    await say(w, "spawn writer name=alpha: PWD", feature);
    await settled(w, 2, feature);
    const ws = threadsOf(w).threads[0].workspace;
    expect(ws.branch).toBe(FEATURE_BRANCH);
    expect(ws.path).toBe(join(real(repo!.root), "demo", FEATURE_BRANCH.replace("/", "-")));
    expect(repo!.git(["rev-parse", ws.branch])).toBe(head);
    const alpha0 = regOf(w).children.find((c) => c.name === "alpha")!;
    const alpha: Record<string, any> = { ...alpha0, workspace: alpha0.workspace ?? alpha0.workspaceCleaned };
    expect(alpha.workspace.branch).toMatch(new RegExp(`^${FEATURE_BRANCH}--alpha-[0-9a-f]{8}$`));
    expect(alpha.workspace.path).toBe(join(real(repo!.root), "demo", alpha.workspace.branch.replace("/", "-")));
    expect(alpha.base).toBe(head); // cut from the feature branch tip
    expect(alpha.cwd).toBe(alpha.workspace.path);

    // the thread's own tools now run in the feature workspace
    await say(w, "pwd", feature);
    expect(s.toolResults.at(-1)).toContain(ws.path);
    await say(w, "pwd");
    expect(s.toolResults.at(-1)).toContain(repo!.dir); // home stays put

    // a second writer reuses the feature workspace
    await say(w, "spawn writer name=beta: other", feature);
    await settled(w, 3, feature);
    await vi.waitFor(() => expect(branches(repo!)).toEqual([FEATURE_BRANCH, "main"]), { timeout: 8000 }); // both clean children's branches are removed at settle
    expect(threadsOf(w).threads[0].workspace).toEqual(ws);
  });

  it("a worktree child's spawn result says the merge is automatic; a shared-checkout child's does not", async () => {
    const { w, s } = await boot();
    await say(w, "spawn writer name=wt iso=worktree: do it");
    const wt = s.toolResults.at(-1)!;
    expect(wt).toContain("its branch is merged into the feature branch automatically");
    expect(wt).toContain("Don't merge by hand; use subagent_merge only after a merge conflict or when asked.");
    await settled(w, 1);
    await say(w, "spawn reader name=ro iso=none: look");
    expect(s.toolResults.at(-1)).not.toContain("merged into the feature branch");
  });

  it("restart keeps the workspaces, the thread's cwd and the guard state", async () => {
    const root = mkdtempSync(join(tmpdir(), "iso-restart-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const r = (repo = makeTempRepo("demo"));
    const first = await boot({ gate, root, repo: r });
    const feature = await openFeature(first.w);
    await say(first.w, "spawn writer name=alpha: SLOW one", feature);
    await say(first.w, "spawn writer name=gamma iso=none: SLOW shared"); // from home: holds the shared checkout
    await vi.waitFor(() => expect(regOf(first.w).children).toHaveLength(2));
    const ws = threadsOf(first.w).threads[0].workspace;
    const before = regOf(first.w).children.map((c) => [c.name, c.guardDir]);
    await first.w.stop();
    tw = undefined;
    open();

    // second process, same root and repo: the children still hold their dirs until they finish
    let open2!: () => void;
    const second = await boot({ gate: new Promise<void>((x) => (open2 = x)), root, repo: r });
    expect(threadsOf(second.w).threads[0].workspace).toEqual(ws);
    expect(regOf(second.w).children.map((c) => [c.name, c.guardDir])).toEqual(before);
    await say(second.w, "spawn writer name=delta iso=none: more"); // gamma was re-acquired on boot
    expect(second.s.toolResults.at(-1)).toContain('isolation: "worktree"');
    await say(second.w, "pwd", feature);
    expect(second.s.toolResults.at(-1)).toContain(ws.path);
    open2();
  });
});

describe("the writer guard", () => {
  it("refuses a second writer in the shared checkout, points to worktree, and allows again after the first is done", async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const { w, s } = await boot({ gate });
    await say(w, "spawn writer name=first iso=none: SLOW hold");
    await vi.waitFor(() => expect(regOf(w).children[0]?.guardDir).toBe(real(repo!.dir)));

    await say(w, "spawn writer name=second iso=none: refused?");
    expect(s.toolResults.at(-1)).toMatch(/sub-agent "first" is already writing in .*isolation: "worktree"/);
    expect(await kids(w)).toHaveLength(1); // no thread, no record, no worktree
    await say(w, "spawn reader name=ro iso=none: reads are fine");
    await say(w, "spawn writer name=third: default is a worktree");
    await vi.waitFor(async () => expect((await kids(w)).filter((c) => c.title !== "first").every((c) => c.state === "done")).toBe(true));
    expect(await kids(w)).toHaveLength(3);

    open();
    await vi.waitFor(async () => expect((await kids(w)).find((c) => c.title === "first")!.state).toBe("done"));
    expect(regOf(w).children.find((c) => c.name === "first")!.guardDir).toBeDefined(); // kept as the record of where it ran
    await say(w, "spawn writer name=fourth iso=none: free again");
    await settled(w, 4);
  });

  it("a stopped writer frees the checkout; a resume takes it back, and is refused while another writer holds it", async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const { w } = await boot({ gate });
    await say(w, "spawn writer name=first iso=none: SLOW hold");
    await vi.waitFor(() => expect(regOf(w).children).toHaveLength(1));
    await w.client.submit(w.home, "stop", { whenBusy: "reject" });
    for await (const _ of w.client.watchTurn(w.home));
    await (w.wolf.server as unknown as { subagents: { stopByName(c: string, n: string): Promise<unknown> } }).subagents.stopByName(
      String(w.wolf.conversation.id),
      "first",
    );
    await vi.waitFor(async () => expect((await kids(w))[0].state).toBe("stopped"));
    await say(w, "spawn writer name=second iso=none: SLOW takes it");
    await vi.waitFor(() => expect(regOf(w).children).toHaveLength(2));
    const msg = await (
      w.wolf.server as unknown as { subagents: { message(c: string, n: string, m: string): Promise<{ text: string; isError?: boolean }> } }
    ).subagents.message(String(w.wolf.conversation.id), "first", "resume");
    expect(msg.isError).toBe(true);
    expect(msg.text).toContain('isolation: "worktree"');
    open();
  });

  it("another thread mid-turn in the same checkout counts as a writer; the caller itself does not", async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const { w, s } = await boot({ gate });
    const feature = await openFeature(w);
    // the caller is mid-turn in the checkout while spawning: fine
    await say(w, "spawn writer name=solo iso=none: alone");
    await settled(w, 1);
    // home mid-turn: a feature thread (still in the shared checkout) may not start a none-writer there
    await w.client.submit(w.home, "HOLD", { whenBusy: "reject" });
    await vi.waitFor(async () => expect((await w.client.getThread(w.home)).busy).toBe(true));
    await say(w, "spawn writer name=blocked iso=none: no", feature);
    expect(s.toolResults.at(-1)).toMatch(/Home thread \(mid-turn\) is already writing .*isolation: "worktree"/);
    await say(w, "spawn writer name=ok iso=worktree: yes", feature);
    await settled(w, 1, feature);
    open();
  });
});

describe("feature workspace safety", () => {
  it("refuses to adopt an existing branch of the same name, changing nothing", async () => {
    const { w, s } = await boot();
    repo!.git(["branch", FEATURE_BRANCH]);
    const feature = await openFeature(w);
    await say(w, "spawn writer name=a: nope", feature);
    expect(s.toolResults.at(-1)).toMatch(/Could not create the worktree: .*already exists.*not recorded as this thread's workspace/);
    expect(await kids(w, feature)).toHaveLength(0);
    expect(threadsOf(w).threads[0].workspace).toBeUndefined();
    expect(branches(repo!)).toEqual([FEATURE_BRANCH, "main"]);
    expect(existsSync(join(repo!.root, "demo"))).toBe(false);
  });

  it("a cwd move reaches the next turn's tools; whether it reaches the in-flight turn is pinned here", async () => {
    const { w, s } = await boot();
    const feature = await openFeature(w);
    await say(w, "spawnpwd writer name=a: PWD", feature);
    await settled(w, 1, feature);
    const ws = threadsOf(w).threads[0].workspace;
    // the bash call that followed the spawn in the same turn already ran in the feature workspace (`../inflight.log`)
    expect(existsSync(join(ws.path, "..", "inflight.log"))).toBe(true);
    expect(existsSync(join(repo!.base, "inflight.log"))).toBe(false);
    await say(w, "pwd", feature);
    expect(s.toolResults.at(-1)!.trim()).toBe(ws.path);
  });

  it("the prompt names the new workspace from the next turn", async () => {
    const { w, s } = await boot();
    const feature = await openFeature(w);
    await say(w, "spawn writer name=a: x", feature);
    await settled(w, 1, feature);
    const ws = threadsOf(w).threads[0].workspace;
    await say(w, "hello", feature);
    const seen = [...s.parentSystems.at(-1)!.matchAll(/Your workspace is ([^\\]*?)\.\\n/g)].map((m) => m[1]);
    expect(seen.at(-1)).toBe(ws.path);
  });

  it("a missing workspace on reopen is dropped: the thread falls back to the wolf's workspace", async () => {
    const root = mkdtempSync(join(tmpdir(), "iso-gone-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const r = (repo = makeTempRepo("demo"));
    const first = await boot({ root, repo: r });
    const feature = await openFeature(first.w);
    await say(first.w, "spawn writer name=a: x", feature);
    await settled(first.w, 1, feature);
    await vi.waitFor(() => expect(regOf(first.w).children[0].workspaceCleaned).toBeDefined(), { timeout: 8000 }); // (the finished child's cleanup must not still be running git when the wolf stops)
    const ws = threadsOf(first.w).threads[0].workspace;
    await first.w.stop();
    tw = undefined;
    rmSync(ws.path, { recursive: true, force: true });
    const second = await boot({ root, repo: r });
    expect(threadsOf(second.w).threads[0].workspace).toBeUndefined();
    await say(second.w, "pwd", feature);
    expect(second.s.toolResults.at(-1)!.trim()).toBe(r.dir);
  });
});

describe("an abandon nobody confirmed", () => {
  type Outcome = { text: string; isError?: boolean };
  type Manager = {
    stopByName(c: string, n: string, abandon: boolean): Promise<Outcome>;
    mergeByName(c: string, n: string, action: string): Promise<Outcome>;
    abandonInfo(c: string, n: string): Promise<{ unmerged?: number; dirty?: number }>;
    ctx: { installs: { abort(id: string): void }; resumeIntent: Map<string, number> };
  };

  async function running() {
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const { w } = await boot({ gate });
    await say(w, "spawn writer name=a: SLOW hold");
    await vi.waitFor(async () => expect((await kids(w))[0]?.state).toBe("running"));
    const rec = regOf(w).children[0];
    const sub = (w.wolf.server as unknown as { subagents: Manager }).subagents;
    const { path, branch } = wsOf(rec);
    return { w, sub, open, id: String(rec.id), caller: String(w.wolf.conversation.id), path, branch };
  }

  const late = {
    "a commit": (path: string) => void repo!.commitFile("late.txt", "late", "late", path),
    "an unsaved file": (path: string) => writeFileSync(join(path, "late.txt"), "late"),
  };
  const refused = (branch: string) =>
    `Not abandoned: ${branch} has, or may have, unmerged commits or uncommitted files. This call deleted nothing. Call the tool again to have the user asked.`;
  const kept = (path: string, branch: string) => {
    expect(readFileSync(join(path, "late.txt"), "utf8")).toBe("late");
    expect(branches(repo!)).toContain(branch);
  };

  for (const [what, land] of Object.entries(late)) {
    it(`stopByName keeps ${what} that lands while the child stops, and says it was stopped`, async () => {
      const { sub, caller, path, branch } = await running();
      const abort = sub.ctx.installs.abort.bind(sub.ctx.installs);
      let landed = false;
      sub.ctx.installs.abort = (id) => {
        if (!landed) land(path);
        landed = true;
        abort(id);
      };
      const res = await sub.stopByName(caller, "a", true);
      expect(res).toEqual({ isError: true, text: `Sub-agent "a" stopped. Message it with subagent_message to resume it.\n${refused(branch)}` });
      kept(path, branch);
    });

    it(`mergeByName abandon keeps ${what} that lands after the gate looked`, async () => {
      const { w, sub, open, id, caller, path, branch } = await running();
      sub.ctx.resumeIntent.set(id, 1);
      open();
      await vi.waitFor(async () => expect((await kids(w))[0].state).toBe("done"));
      expect(await sub.abandonInfo(caller, "a")).toMatchObject({ unmerged: 0, dirty: 0 });
      land(path);
      sub.ctx.resumeIntent.delete(id);
      expect(await sub.mergeByName(caller, "a", "abandon")).toEqual({ isError: true, text: refused(branch) });
      kept(path, branch);
    });
  }

  it("an abandon of a child whose thread is still running deletes nothing", async () => {
    const { w, sub, open, id, caller, path, branch } = await running();
    sub.ctx.resumeIntent.set(id, 1);
    open();
    await vi.waitFor(async () => expect((await kids(w))[0].state).toBe("done"));
    sub.ctx.resumeIntent.delete(id);
    const { port } = sub.ctx as unknown as { port: { thread(id: string): object | undefined } };
    Object.defineProperty(port.thread(id)!, "isRunning", { configurable: true, get: () => true });
    expect(await sub.mergeByName(caller, "a", "abandon")).toEqual({
      isError: true,
      text: 'Not abandoned: the thread of "a" is still running: stop it first.',
    });
    expect(existsSync(path)).toBe(true);
    expect(branches(repo!)).toContain(branch);
  });

  it("stopByName refusing before the stop does not claim to have stopped the child", async () => {
    const { w, sub, open, caller, path, branch } = await running();
    writeFileSync(join(path, "late.txt"), "late");
    expect(await sub.stopByName(caller, "a", true)).toEqual({ isError: true, text: refused(branch) });
    expect((await kids(w))[0].state).toBe("running");
    open();
  });
});

describe("rollback and edge repos", () => {
  it("a spawn whose conversation cannot be created leaves no worktree, branch or guard", async () => {
    const { w } = await boot();
    const m = (w.wolf.server as unknown as { subagents: { ctx: { opts: { createOwned: () => Promise<never> } } } }).subagents.ctx;
    m.opts.createOwned = async () => {
      throw new Error("boom");
    };
    await say(w, "spawn writer name=a: x");
    expect(await kids(w)).toHaveLength(0);
    expect(branches(repo!)).toEqual(["main"]);
    expect(repo!.git(["worktree", "list"]).split("\n")).toHaveLength(1);
    // the guard is free again
    m.opts.createOwned = undefined as never;
  });

  it("a resume re-acquires the guard for a stopped writer", async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const { w, s } = await boot({ gate });
    const sub = (w.wolf.server as unknown as { subagents: { stopByName(c: string, n: string): Promise<unknown> } }).subagents;
    await say(w, "spawn writer name=first iso=none: SLOW hold");
    await vi.waitFor(() => expect(regOf(w).children).toHaveLength(1));
    await sub.stopByName(String(w.wolf.conversation.id), "first");
    await vi.waitFor(async () => expect((await kids(w))[0].state).toBe("stopped"));
    await say(w, "message first: SLOW again");
    await vi.waitFor(async () => expect((await kids(w))[0].state).toBe("running"));
    await say(w, "spawn writer name=second iso=none: refused");
    expect(s.toolResults.at(-1)).toMatch(/sub-agent "first" is already writing/);
    open();
  });

  it("works from a linked worktree (.git is a file): the child is cut from the main repo", async () => {
    const r = (repo = makeTempRepo("demo"));
    const linked = join(r.base, "linked");
    r.git(["worktree", "add", "-b", "side", linked]);
    const s = scripted();
    tw = await startTestWolf({ script: Array.from({ length: 30 }, () => s.step), workspace: linked, yaml: `worktree:\n  root: ${r.root}\n` });
    const dir = join(tw.root, "agent", "agents");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "writer.md"), agentFile("writer", "read, write, bash"));
    await say(tw, "spawn writer name=a: x");
    await settled(tw, 1);
    const rec = regOf(tw).children[0];
    expect((rec.workspace ?? rec.workspaceCleaned).path).toContain(join(real(r.root), "demo"));
    expect(rec.base).toBe(r.git(["rev-parse", "side"]));
  });

  it("refuses a writer when git cannot read the repository (unborn HEAD); a reader runs in place", async () => {
    const r = (repo = makeTempRepo("demo"));
    const bare = join(r.base, "fresh");
    mkdirSync(bare);
    r.git(["init", "-q", "-b", "main"], bare);
    const s = scripted();
    tw = await startTestWolf({ script: Array.from({ length: 30 }, () => s.step), workspace: bare, yaml: `worktree:\n  root: ${r.root}\n` });
    const dir = join(tw.root, "agent", "agents");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "writer.md"), agentFile("writer", "read, write, bash"));
    writeFileSync(join(dir, "reader.md"), agentFile("reader", "read, grep"));
    await say(tw, "spawn writer name=a: x");
    expect(s.toolResults.at(-1)).toMatch(/Could not create the worktree|Refused/);
    expect(await kids(tw)).toHaveLength(0);
    await say(tw, "spawn reader name=r: x");
    await settled(tw, 1);
  });
});

describe("dependencies in a new worktree", () => {
  /** A fake `pnpm` first on PATH: records pid, cwd, argv and env; prints "boom"; waits for the gate file when gated; exits with `code`. */
  function fakePnpm(o: { code?: number; gated?: boolean } = {}) {
    const dir = mkdtempSync(join(tmpdir(), "fake-pnpm-"));
    const log = join(dir, "calls.log");
    const gateFile = join(dir, "gate");
    const pidFile = join(dir, "pid");
    writeFileSync(
      join(dir, "pnpm"),
      `#!/bin/sh\necho $$ > ${pidFile}\necho "$PWD :: $@ :: CI=$CI :: WP=$WOLFPACK_TEST" >> ${log}\necho boom\n${o.gated ? `n=0\nwhile [ ! -f ${gateFile} ] && [ $n -lt 300 ]; do sleep 0.1; n=$((n+1)); done\n` : ""}exit ${o.code ?? 0}\n`,
    );
    chmodSync(join(dir, "pnpm"), 0o755);
    const prev = process.env.PATH;
    process.env.PATH = `${dir}:${prev}`;
    fakeDirs.push(dir);
    // (idempotent) release the gate, kill whatever still runs from this dir, put PATH back, remove the dir
    const cleanup = () => {
      try {
        writeFileSync(gateFile, "");
      } catch {
        /* dir already gone */
      }
      for (const pid of pidsIn(dir)) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          /* gone */
        }
      }
      process.env.PATH = prev;
      rmSync(dir, { recursive: true, force: true });
    };
    cleanups.push(cleanup);
    const started = () => existsSync(log);
    return { dir, cleanup, log, started, open: () => writeFileSync(gateFile, ""), pid: () => Number(readFileSync(pidFile, "utf8").trim()) };
  }
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const firstText = async (w: TestWolf, i = 0) => (await w.client.getThread((await kids(w))[i].id)).messages[0]?.text ?? "";
  const lockedRepo = () => {
    repo = makeTempRepo("demo");
    repo.commitFile("pnpm-lock.yaml", "lockfileVersion: '9.0'\n");
    return repo;
  };

  // A gated fake pnpm must never outlive its test, whatever the test did (stopped the wolf, failed early, never opened the gate).
  const fakeDirs: string[] = [];
  const pidsIn = (dir: string): number[] =>
    spawnSync("pgrep", ["-f", dir], { encoding: "utf8" })
      .stdout.split("\n")
      .filter(Boolean)
      .map(Number)
      .filter((n) => n !== process.pid);
  afterAll(() => {
    const leaked = fakeDirs.flatMap((d) => pidsIn(d).map((pid) => `${pid} (${d})`));
    for (const l of leaked) {
      try {
        process.kill(Number(l.split(" ")[0]), "SIGKILL");
      } catch {
        /* gone */
      }
    }
    expect(leaked, "fake pnpm processes still alive after the suite").toEqual([]);
  });

  it("the fake pnpm's cleanup kills a process that is still waiting on its gate", async () => {
    const pnpm = fakePnpm({ gated: true });
    const child = spawn(join(pnpm.dir, "pnpm"), ["install"], { stdio: "ignore", detached: true });
    child.unref();
    await vi.waitFor(() => expect(pidsIn(pnpm.dir).length).toBeGreaterThan(0));
    pnpm.cleanup();
    await vi.waitFor(() => expect(pidsIn(pnpm.dir)).toEqual([]));
  });

  it("the fake pnpm's gate script gives up by itself", () => {
    const pnpm = fakePnpm({ gated: true });
    expect(readFileSync(join(pnpm.dir, "pnpm"), "utf8")).toMatch(/\[ \$n -lt 300 \]/); // a bounded wait loop, not an endless one
    pnpm.cleanup();
  });

  it("spawn returns before the install finishes; the child is told the outcome once it has", async () => {
    const pnpm = fakePnpm({ gated: true });
    const { w } = await boot({ repo: lockedRepo() });
    await say(w, "spawn writer: PWD please"); // (returns with the install still running)
    await vi.waitFor(() => expect(pnpm.started()).toBe(true));
    const [kid] = await kids(w);
    expect(kid.state).toBe("running");
    expect((await w.client.getThread(kid.id)).messages).toHaveLength(0);
    pnpm.open();
    await settled(w, 1);
    const [rec] = regOf(w).children;
    expect(rec.brief).toBe("PWD please");
    expect(await firstText(w)).toMatch(/^Dependencies: installed with pnpm in [0-9.]+ s\n\nPWD please$/);
    expect(readFileSync(pnpm.log, "utf8").trim()).toContain(`${wsOf(rec).path} :: install --frozen-lockfile --prefer-offline`);
  });

  it("gives pnpm no WOLFPACK_* variables and CI=true", async () => {
    process.env.WOLFPACK_TEST = "leak";
    cleanups.push(() => {
      delete process.env.WOLFPACK_TEST;
    });
    const pnpm = fakePnpm();
    const { w } = await boot({ repo: lockedRepo() });
    await say(w, "spawn writer: PWD please");
    await settled(w, 1);
    expect(readFileSync(pnpm.log, "utf8")).toContain(":: CI=true :: WP=\n");
  });

  it("a queued child gets the line too, when it starts", async () => {
    fakePnpm();
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const r = lockedRepo();
    const { w } = await boot({ gate, repo: r, yaml: `worktree:\n  root: ${r.root}\nsubagents:\n  maxRunning: 1\n` });
    await say(w, "spawn writer name=one: SLOW first");
    await say(w, "spawn writer name=two: PWD second");
    await vi.waitFor(async () => expect((await kids(w)).map((k) => k.state).sort()).toEqual(["queued", "running"]));
    open();
    await settled(w, 2);
    const two = (await kids(w)).find((k) => k.title?.includes("two") || regOf(w).children.find((c) => c.id === k.id)?.name === "two")!;
    expect((await w.client.getThread(two.id)).messages[0].text).toMatch(/^Dependencies: installed with pnpm in [0-9.]+ s\n\nPWD second$/);
  });

  it("stopping the child during the install kills pnpm, and the child never gets its brief", async () => {
    const pnpm = fakePnpm({ gated: true });
    const { w } = await boot({ repo: lockedRepo() });
    await say(w, "spawn writer name=w1: PWD please");
    await vi.waitFor(() => expect(pnpm.started()).toBe(true));
    const pid = pnpm.pid();
    expect(alive(pid)).toBe(true);
    await say(w, "stop w1");
    await vi.waitFor(() => expect(alive(pid)).toBe(false));
    pnpm.open();
    await new Promise((r) => setTimeout(r, 300));
    const [kid] = await kids(w);
    expect(kid.state).toBe("stopped");
    expect((await w.client.getThread(kid.id)).messages).toHaveLength(0);
  });

  it("a failed install is told to the child with the log tail; the child still runs, and its clean worktree goes at settle", async () => {
    fakePnpm({ code: 1 });
    const { w } = await boot({ repo: lockedRepo() });
    await say(w, "spawn writer: PWD please");
    await settled(w, 1);
    const [rec] = regOf(w).children; // (read before the settle cleanup clears rec.workspace; only the id is used)
    const text = await firstText(w);
    expect(text).toMatch(
      /^Dependencies: install failed \(exit 1, log: .*pnpm-install\.log\); run `pnpm install` yourself\nLast log lines:\nboom\n\nPWD please$/,
    );
    await vi.waitFor(() => expect(ledgerOf(w, rec.id)).toContain("removed the finished worktree")); // (a clean, merged worktree loses nothing; a resume recreates it)
    const path = /removed the finished worktree (\S+)/.exec(ledgerOf(w, rec.id))![1];
    expect(existsSync(path)).toBe(false);
  });

  it("without a pnpm-lock.yaml nothing is installed and the brief is unchanged", async () => {
    const pnpm = fakePnpm();
    const { w } = await boot();
    await say(w, "spawn writer: PWD please");
    await settled(w, 1);
    expect(pnpm.started()).toBe(false);
    expect(await firstText(w)).toBe("PWD please");
  });

  it("a reader gets no install", async () => {
    const pnpm = fakePnpm();
    const { w } = await boot({ repo: lockedRepo() });
    await say(w, "spawn reader: look");
    await settled(w, 1);
    expect(pnpm.started()).toBe(false);
  });

  it("a message sent during the install waits with the brief: ONE submit of line + brief + message, and the child is not failed", async () => {
    const pnpm = fakePnpm({ gated: true });
    const { w } = await boot({ repo: lockedRepo() });
    await say(w, "spawn writer name=w1: PWD please");
    await vi.waitFor(() => expect(pnpm.started()).toBe(true));
    await say(w, "message w1: and also this");
    expect((await w.client.getThread((await kids(w))[0].id)).messages).toHaveLength(0);
    pnpm.open();
    await settled(w, 1);
    const msgs = (await w.client.getThread((await kids(w))[0].id)).messages.filter((m) => m.role === "user");
    expect(msgs).toHaveLength(1);
    expect(msgs[0].text).toMatch(/^Dependencies: installed with pnpm in [0-9.]+ s\n\nPWD please\n\nand also this$/);
    expect(regOf(w).children[0].state).toBe("done");
  });

  it("an owner's message to the child during the install waits with the brief: ONE submit of line + brief + message", async () => {
    const pnpm = fakePnpm({ gated: true });
    const { w } = await boot({ repo: lockedRepo() });
    await say(w, "spawn writer name=w1: PWD please");
    await vi.waitFor(() => expect(pnpm.started()).toBe(true));
    const id = (await kids(w))[0].id;
    await w.client.submit(id, "from the owner", { whenBusy: "followUp" });
    expect((await w.client.getThread(id)).messages).toHaveLength(0);
    pnpm.open();
    await settled(w, 1);
    const msgs = (await w.client.getThread(id)).messages.filter((m) => m.role === "user");
    expect(msgs).toHaveLength(1);
    expect(msgs[0].text).toMatch(/^Dependencies: installed with pnpm in [0-9.]+ s\n\nPWD please\n\nfrom the owner$/);
    expect(regOf(w).children[0].state).toBe("done");
  });

  it("recover re-runs the install a restart cut off: the child gets line + brief", async () => {
    const pnpm = fakePnpm({ gated: true });
    const root = mkdtempSync(join(tmpdir(), "iso-deps-restart-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const r = lockedRepo();
    const first = await boot({ root, repo: r });
    await say(first.w, "spawn writer: PWD please");
    await vi.waitFor(() => expect(pnpm.started()).toBe(true));
    const firstPid = pnpm.pid();
    await first.w.stop();
    tw = undefined;
    await vi.waitFor(() => expect(alive(firstPid)).toBe(false)); // (closing the first wolfd killed its pnpm)
    pnpm.open();
    const second = await boot({ root, repo: r });
    await settled(second.w, 1);
    expect(await firstText(second.w)).toMatch(/^Dependencies: installed with pnpm in [0-9.]+ s\n\nPWD please$/);
    expect(readFileSync(pnpm.log, "utf8").trim().split("\n")).toHaveLength(2); // one install per process
  });

  it("a queued child whose install was cut off by a restart is installed when it starts", async () => {
    const pnpm = fakePnpm({ gated: true });
    const root = mkdtempSync(join(tmpdir(), "iso-deps-queued-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const r = lockedRepo();
    const yaml = `worktree:\n  root: ${r.root}\nsubagents:\n  maxRunning: 1\n`;
    const first = await boot({ root, repo: r, yaml });
    await say(first.w, "spawn writer name=one: PWD first");
    await say(first.w, "spawn writer name=two: PWD second");
    await vi.waitFor(async () => expect((await kids(first.w)).map((k) => k.state).sort()).toEqual(["queued", "running"]));
    await first.w.stop();
    tw = undefined;
    pnpm.open();
    const second = await boot({ root, repo: r, yaml });
    await settled(second.w, 2);
    for (const k of await kids(second.w)) {
      expect((await second.w.client.getThread(k.id)).messages[0].text).toMatch(/^Dependencies: installed with pnpm in [0-9.]+ s\n\nPWD (first|second)$/);
    }
  });

  it("a child stopped during the install and then resumed gets a new install, then line + brief + message", async () => {
    const pnpm = fakePnpm({ gated: true });
    const { w } = await boot({ repo: lockedRepo() });
    await say(w, "spawn writer name=w1: PWD please");
    await vi.waitFor(() => expect(pnpm.started()).toBe(true));
    await say(w, "stop w1");
    await vi.waitFor(() => expect(regOf(w).children[0].state).toBe("stopped"));
    pnpm.open(); // (the first install is already killed; the next one passes at once)
    await say(w, "message w1: carry on");
    await settled(w, 1);
    const msgs = (await w.client.getThread((await kids(w))[0].id)).messages.filter((m) => m.role === "user");
    expect(msgs).toHaveLength(1);
    expect(msgs[0].text).toMatch(/^Dependencies: installed with pnpm in [0-9.]+ s\n\nPWD please\n\ncarry on$/);
    expect(readFileSync(pnpm.log, "utf8").trim().split("\n")).toHaveLength(2);
  });

  /**
   * Holds the submits to child conversations created from now on until opened (the wolf runs in this process, so its
   * engine's createOwned is wrapped; restored after the test). `submits` records each child input.
   */
  function gateChildSubmits(w: TestWolf, opts: { swallow?: boolean } = {}) {
    const convs = w.wolf.engine.conversations;
    const orig = convs.createOwned.bind(convs);
    let armed = true;
    let entered = 0;
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const submits: string[] = [];
    convs.createOwned = async (...args: Parameters<typeof orig>) => {
      const swallow = opts.swallow;
      const made = await orig(...args);
      const submit = made.conversation.submit.bind(made.conversation);
      made.conversation.submit = async (o): ReturnType<typeof submit> => {
        submits.push(typeof o.input === "string" ? o.input : JSON.stringify(o.input));
        if (swallow) return {} as never; // (acknowledged but never delivered: wolfd "goes down" before the brief lands)
        if (armed) {
          entered++;
          await gate;
        }
        return submit(o);
      };
      return made;
    };
    cleanups.push(() => {
      convs.createOwned = orig;
    });
    return {
      submits,
      entered: () => entered,
      open: () => {
        armed = false;
        open();
      },
      disarm: () => {
        armed = false;
      },
    };
  }
  const userTexts = async (w: TestWolf, i = 0) =>
    (await w.client.getThread((await kids(w))[i].id)).messages.filter((m) => m.role === "user").map((m) => m.text);

  it("a message while the brief submit is in flight (after the install) is neither lost nor turns into a second brief", async () => {
    fakePnpm();
    const { w } = await boot({ repo: lockedRepo() });
    const g = gateChildSubmits(w);
    void w.client.submit(w.home, "spawn writer name=w1: PWD please", { whenBusy: "reject" });
    await vi.waitFor(() => expect(g.entered()).toBe(1), { timeout: 8000 });
    const [kid] = await kids(w);
    await w.client.submit(kid.id, "mid message", { whenBusy: "reject" });
    g.open();
    await vi.waitFor(async () => expect((await userTexts(w)).join("\n")).toContain("mid message"), { timeout: 8000 });
    await settled(w, 1);
    const texts = await userTexts(w);
    expect(texts.filter((t) => t.includes("PWD please"))).toHaveLength(1); // one brief
    expect(texts.filter((t) => t.includes("mid message"))).toHaveLength(1); // delivered once
    expect(texts[0]).toMatch(/^Dependencies: installed with pnpm in [0-9.]+ s\n\nPWD please$/); // (the message was not in the input already built)
    expect(regOf(w).children[0]).toMatchObject({ state: "done" });
    expect(regOf(w).children[0].pending ?? []).toEqual([]);
  });

  it("the same on the no-lockfile path: a message while spawn's inline brief submit is in flight", async () => {
    const pnpm = fakePnpm();
    const { w } = await boot();
    const g = gateChildSubmits(w);
    void w.client.submit(w.home, "spawn writer name=w1: PWD please", { whenBusy: "reject" });
    await vi.waitFor(() => expect(g.entered()).toBe(1), { timeout: 8000 });
    const [kid] = await kids(w);
    await w.client.submit(kid.id, "mid message", { whenBusy: "reject" });
    g.open();
    await vi.waitFor(async () => expect((await userTexts(w)).join("\n")).toContain("mid message"), { timeout: 8000 });
    await settled(w, 1);
    const texts = await userTexts(w);
    expect(texts.filter((t) => t.includes("PWD please"))).toHaveLength(1);
    expect(texts.filter((t) => t.includes("mid message"))).toHaveLength(1);
    expect(texts[0]).toBe("PWD please");
    expect(pnpm.started()).toBe(false);
    expect(regOf(w).children[0]).toMatchObject({ state: "done" });
  });

  it("recover without a lockfile still submits the plain brief inline, as before", async () => {
    const pnpm = fakePnpm();
    const root = mkdtempSync(join(tmpdir(), "iso-deps-recover-plain-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    repo = makeTempRepo("demo");
    const first = await boot({ root, repo });
    const g = gateChildSubmits(first.w, { swallow: true }); // (the brief never lands: wolfd goes down first)
    await say(first.w, "spawn writer: PWD please");
    expect(g.submits).toEqual(["PWD please"]);
    expect(regOf(first.w).children[0].state).toBe("running");
    await first.w.stop();
    tw = undefined;
    const second = await boot({ root, repo });
    await settled(second.w, 1);
    expect(await userTexts(second.w)).toEqual(["PWD please"]);
    expect(pnpm.started()).toBe(false);
  });

  it("a child whose thread is gone when the install finishes is settled as failed, not left running", async () => {
    const pnpm = fakePnpm({ gated: true });
    const { w } = await boot({ repo: lockedRepo() });
    await say(w, "spawn writer name=w1: PWD please");
    await vi.waitFor(() => expect(pnpm.started()).toBe(true));
    const [kid] = await kids(w);
    (w.wolf.server as unknown as { threads: Map<string, unknown> }).threads.delete(kid.id);
    pnpm.open();
    await vi.waitFor(() => expect(regOf(w).children[0].state).toBe("failed"));
  });
});
