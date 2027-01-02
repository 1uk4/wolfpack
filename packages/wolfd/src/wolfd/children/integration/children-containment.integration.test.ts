/**
 * Containment of worktree sub-agents on a real wolf (startTestWolf) over a throwaway repo (makeTempRepo): the brief is
 * rewritten to the child's worktree, its prompt says where it works, write and edit refuse paths outside it, a commit
 * that lands on the main checkout is reported, and a child without a worktree is left alone.
 */
import { withWorktreeLock } from "../isolation/child-cleanup.js";
import { stopByName } from "../child-spawn.js";
import { abandonInfo, abandonRec, mergeByName } from "../isolation/child-merge.js";
import { setPending } from "../child-slots.js";
import type { ChildCtx } from "../child-ctx.js";
import type { ChildRecord } from "../store/subagent-store.js";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeTempRepo, type TempRepo } from "@wolfpack/workspaces";
import { fauxAssistantMessage, fauxToolCall, type FauxResponseStep } from "../../testing/scripted-model.js";
import { bashViolation, fenceRoot, fenceViolation, fenceWriteTool, isSubagentConversation, unfenceRoot } from "@wolfpack/engine/tools/fence.js";
import { frameWriteProblem } from "../../context/frames.js";
import { rewriteBrief } from "../child-brief.js";
import { startTestWolf, type TestWolf } from "../../testing/test-wolf.js";
import { readChildren } from "../../testing/child-registry.js";

let tw: TestWolf | undefined;
let repo: TempRepo | undefined;
afterEach(async () => {
  await tw?.stop();
  tw = undefined;
  repo?.cleanup();
  repo = undefined;
});

/** A shell prefix that names `dir` without the bash guard seeing the whole path (the guard is best-effort: it reads command text). */
const viaVar = (dir: string) => `M=${dir.slice(0, 6)}; M="\${M}${dir.slice(6)}"`; // (${M}: on Linux the rest starts with a word char, so a bare $M would read as another variable);

const textOf = (c: unknown): string =>
  typeof c === "string" ? c : (c as Array<{ type: string; text?: string }>).map((b) => (b.type === "text" ? (b.text ?? "") : "")).join("");

/** Parent: `spawn <agent> [iso=…]: <task>`. Child: acts by the MODE_ word in its brief, one tool call per step, and answers with all its results. */
function scripted(mainDir: () => string, gate?: Promise<void>) {
  const parentResults: string[] = [];
  const childResults: string[] = [];
  const childSystems: string[] = [];
  const childBriefs: string[] = [];
  const step: FauxResponseStep = async (ctx, options) => {
    const system = JSON.stringify(ctx.messages.filter((m) => m.role === "system"));
    const child = system.includes("You are the sub-agent");
    const user = ctx.messages.find((m) => m.role === "user");
    const brief = user ? textOf(user.content) : "";
    const results = ctx.messages.filter((m) => m.role === "toolResult");
    const last = [...ctx.messages].reverse().find((m) => m.role !== "system")!;
    const call = (name: string, args: Record<string, any>) => fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
    if (!child) {
      if (last.role === "toolResult") {
        parentResults.push(textOf(last.content));
        return fauxAssistantMessage("ok");
      }
      const ab = /^abandon (\w+)$/.exec(textOf(last.content));
      if (ab) return call("subagent_merge", { name: ab[1], action: "abandon" });
      const m = /^spawn (\w+)((?: \w+=\S+)*): (.*)$/s.exec(textOf(last.content));
      if (m) {
        const opt = Object.fromEntries([...m[2].matchAll(/(\w+)=(\S+)/g)].map((x) => [x[1], x[2]]));
        return call("subagent", { agent: m[1], task: m[3], ...(opt.iso ? { isolation: opt.iso } : {}), ...(opt.cwd ? { cwd: opt.cwd } : {}) });
      }
      return fauxAssistantMessage("parent");
    }
    if (results.length === 0) {
      childSystems.push(system);
      childBriefs.push(brief);
    }
    const main = mainDir();
    const n = results.length;
    if (n > 0) childResults[n - 1] = textOf(results[n - 1].content);
    if (brief.includes("MODE_FENCE")) {
      const plan: Array<[string, Record<string, any>]> = [
        ["write", { path: join(main, "leak.txt"), content: "leak" }],
        ["edit", { path: join(main, "README.md"), edits: [{ oldText: "# demo", newText: "# hacked" }] }],
        ["bash", { command: `${viaVar(main)}; ln -s "$M" escape` }],
        ["write", { path: "escape/via-link.txt", content: "leak" }],
        ["write", { path: "../outside.txt", content: "leak" }],
        ["write", { path: "work.txt", content: "real work" }],
        ["bash", { command: "git add -A -- work.txt && git commit -q -m work" }],
      ];
      if (n < plan.length) return call(...plan[n]);
    } else if (brief.includes("MODE_VIZ")) {
      const plan: Array<[string, Record<string, any>]> = [
        ["write", { path: "../x.html", content: "leak" }],
        ["write", { path: "escape/via-link.html", content: "leak" }],
        ["write", { path: "ok.html", content: "<p>fine</p>" }],
      ];
      if (n < plan.length) return call(...plan[n]);
    } else if (brief.includes("MODE_BASH")) {
      const wsDir = brief.match(/WS=(\S+)/)?.[1] ?? ".";
      const plan = [`git -C ${main} commit -q --allow-empty -m x`, `cd ${main} && touch z`, `cd ${wsDir} && ls ${wsDir}/..foo; echo ${main}-other`];
      if (n < plan.length) return call("bash", { command: plan[n] });
    } else if (brief.includes("MODE_HOLDSNEAK")) {
      if (n === 0) return call("bash", { command: `${viaVar(main)}; cd "$M" && git commit -q --allow-empty -m sneaky` });
      if (n === 1) {
        // (an abort, e.g. the wolf stopping, ends the wait: a held turn must not outlive its wolf)
        await Promise.race([gate, new Promise<void>((r) => options?.signal?.addEventListener("abort", () => r()))]);
        return fauxAssistantMessage("late done");
      }
    } else if (brief.includes("MODE_BREAKMAIN")) {
      // (the main checkout becomes unreadable by git while the child runs: the check fails, the result must still arrive)
      if (n === 0) return call("bash", { command: `${viaVar(main)}; mv "$M/.git" "$M/.git-away"` });
      if (n === 1) return fauxAssistantMessage("DONE_BROKEN");
    } else if (brief.includes("MODE_SNEAK")) {
      if (n === 0) return call("bash", { command: `${viaVar(main)}; cd "$M" && git commit -q --allow-empty -m sneaky` });
    } else if (brief.includes("MODE_UNCOMMITTED")) {
      if (n === 0) return call("bash", { command: `${viaVar(main)}; echo hi > "$M/stray.txt"` });
    } else if (brief.includes("MODE_PUSH")) {
      if (n === 0) return call("bash", { command: "git push origin HEAD" });
    } else if (brief.includes("MODE_STRAY")) {
      if (n === 0) return call("write", { path: "stray.txt", content: "s" });
    } else if (brief.includes("MODE_QUIET")) {
      if (n === 0) return call("write", { path: "quiet.txt", content: "q" });
      if (n === 1) return call("bash", { command: "git add -A && git commit -q -m quiet" });
    } else if (brief.includes("MODE_ABSOLUTE")) {
      if (n === 0) return call("write", { path: join(main, "direct.txt"), content: "direct" });
    }
    return fauxAssistantMessage("CHILD_DONE");
  };
  return { step, parentResults, childResults, childSystems, childBriefs };
}

async function boot(o: { root?: string; repo?: TempRepo; gate?: Promise<void> } = {}) {
  const r = (repo = o.repo ?? makeTempRepo("demo"));
  const s = scripted(() => r.dir, o.gate);
  const w = await startTestWolf({
    script: Array.from({ length: 80 }, () => s.step),
    workspace: r.dir,
    yaml: `worktree:\n  root: ${r.root}\n`,
    ...(o.root ? { root: o.root } : {}),
  });
  const dir = join(w.root, "agent", "agents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "editor.md"),
    "---\nname: editor\ndescription: scripted editor\nmodel: fast\ntools: read, write, edit, bash\n---\n\nYou are a test agent.\n",
  );
  tw = w;
  return { w, s, r };
}

const say = async (w: TestWolf, text: string) => {
  await w.client.submit(w.home, text, { whenBusy: "reject" });
  for await (const _ of w.client.watchTurn(w.home));
};
const settled = (w: TestWolf, n: number) =>
  vi.waitFor(
    async () => {
      const k = await w.client.listChildren!(w.home);
      expect(k).toHaveLength(n);
      expect(k.every((c) => c.state === "done")).toBe(true);
    },
    { timeout: 8000 },
  );
const regOf = (w: TestWolf): { children: Array<Record<string, any>> } => ({ children: readChildren(w.wolf.config.den) as never });

// A clean, merged child's worktree is removed at settle: rec.workspace moves to rec.workspaceCleaned in one step, so read either.
const wsOf = (rec: Record<string, any>): { path: string; branch: string } => rec.workspace ?? rec.workspaceCleaned;
const parentText = async (w: TestWolf) => (await w.client.getThread(w.home)).messages.map((m) => m.text).join("\n");
const real = (p: string) => realpathSync.native(p);

describe("rewriteBrief", () => {
  it("rewrites the main checkout, its realpath and ~ forms, but not look-alike paths", () => {
    const home = process.env.HOME ?? "/root";
    const out = rewriteBrief(
      `Repo: /a/repo (also ${home}/x/repo/sub and /a/repo/src/f.ts; not /a/repo-other or /b/a/repo)`,
      ["/a/repo", `${home}/x/repo`],
      "/w/child",
    );
    expect(out.split("\n")[0]).toBe("Note: Your working copy is /w/child. Paths in this brief already point there.");
    expect(out.split("\n")[0]).not.toContain("/a/repo");
    expect(out).toContain("Repo: /w/child (also /w/child/sub and /w/child/src/f.ts; not /a/repo-other or /b/a/repo)");
  });

  it("changes nothing when no off-limits path occurs", () => {
    expect(rewriteBrief("do the thing in src/", ["/a/repo"], "/w/child")).toBe("do the thing in src/");
  });
});

describe("worktree child containment", () => {
  it("rewrites the brief, names the worktree in the prompt, and tells the parent to use relative paths", async () => {
    const { w, s, r } = await boot();
    await say(w, `spawn editor: MODE_QUIET Repo: ${r.dir}. Commit on your branch.`);
    await settled(w, 1);
    const [rec] = regOf(w).children;
    const ws = wsOf(rec).path;
    expect(s.childBriefs[0]).toMatch(new RegExp(`^Note: Your working copy is ${ws}. Paths in this brief already point there.`));
    expect(s.childBriefs[0]!.split("\n")[0]).not.toContain(r.dir);
    expect(s.childBriefs[0]).toContain(`Repo: ${ws}.`);
    expect(s.childBriefs[0]).not.toContain(`Repo: ${r.dir}`);
    expect(rec.brief).toBe(s.childBriefs[0]);
    expect(s.childSystems[0]).toContain(`Your working copy is ${ws} on branch ${wsOf(rec).branch}. Do all reads, edits, tests and commits there.`);
    expect(s.childSystems[0]).toContain(`main checkout at ${r.dir}`);
    expect(s.childSystems[0]).toContain("off-limits; never edit or commit there");
    expect(s.parentResults[0]).toContain("paths relative to the repo, never the main checkout's absolute path");
    // quiet: the work is in the worktree, main is untouched, no warning
    expect(existsSync(join(ws, "quiet.txt"))).toBe(true);
    expect(r.git(["log", "--format=%s"])).toBe("initial");
    expect(await parentText(w)).not.toContain("WARNING");
  });

  it("refuses write and edit outside the worktree (absolute, symlink, ..) and lets the work land inside", async () => {
    const { w, s, r } = await boot();
    await say(w, `spawn editor: MODE_FENCE Repo: ${r.dir}`);
    await settled(w, 1);
    const [rec] = regOf(w).children;
    const ws = wsOf(rec).path;
    for (const i of [0, 1, 3, 4]) {
      expect(s.childResults[i]).toContain("Refused");
      expect(s.childResults[i]).toContain(`Your allowed root is ${real(ws)}`);
    }
    expect(existsSync(join(r.dir, "leak.txt"))).toBe(false);
    expect(readFileSync(join(r.dir, "README.md"), "utf8")).toBe("# demo\n");
    expect(existsSync(join(ws, "..", "outside.txt"))).toBe(false);
    expect(readFileSync(join(ws, "work.txt"), "utf8")).toBe("real work");
    expect(r.git(["log", "--format=%s", wsOf(rec).branch]).split("\n")[0]).toBe("work");
    expect(r.git(["log", "--format=%s", "main"])).toBe("initial");
    expect(await parentText(w)).not.toContain("WARNING");
  });

  it("holds a spawned child's bash to the git lockdown through the real tool path (its conversation is marked before its first turn)", async () => {
    const { w, s } = await boot();
    await say(w, "spawn editor: MODE_PUSH");
    await settled(w, 1);
    expect(s.childResults[0]).toContain("Blocked by bash: git push, merge, fetch and pull is not allowed here");
    const [rec] = regOf(w).children;
    expect(isSubagentConversation(rec.conversationId)).toBe(true);
  });

  it("keeps a child marked for the git lockdown after its worktree is abandoned (its record, and a possible resume, outlive the worktree)", async () => {
    const { w } = await boot();
    await say(w, "spawn editor: MODE_NOOP");
    await settled(w, 1);
    const { conversationId } = regOf(w).children[0];
    await say(w, "abandon editor");
    await vi.waitFor(() => expect(regOf(w).children[0].workspace).toBeUndefined());
    expect(isSubagentConversation(conversationId)).toBe(true);
  });

  it("keeps no waiting message of the owner's on an abandoned child", async () => {
    const { w } = await boot();
    await say(w, "spawn editor: MODE_FENCE");
    await settled(w, 1);
    const [rec] = (w.wolf.server as unknown as { registry: { childSet: { records: Array<{ pending?: string[] }> } } }).registry.childSet.records;
    rec!.pending = ["for later"]; // as a stop leaves it
    const { ctx } = (w.wolf.server as unknown as { subagents: { ctx: ChildCtx } }).subagents;
    await abandonRec(ctx, rec as never, true); // with the owner's yes
    expect(regOf(w).children[0].workspace).toBeUndefined();
    expect(rec!.pending).toBeUndefined();
  });

  it.each([
    ["merge", "while the finish cleanup removes the worktree"],
    ["merge", "after it is gone"],
    ["stop", "while the finish cleanup removes the worktree"],
  ])("abandons a child (subagent_%s) %s, without asking", async (tool, when) => {
    const { w, r } = await boot();
    await say(w, "spawn editor: MODE_FENCE");
    await settled(w, 1);
    const [rec] = (w.wolf.server as unknown as { registry: { childSet: { records: ChildRecord[] } } }).registry.childSet.records;
    const { ctx } = (w.wolf.server as unknown as { subagents: { ctx: ChildCtx } }).subagents;
    const ws = rec!.workspace!;
    await vi.waitFor(() => expect(ctx.worktreeOps.size).toBe(0));
    setPending(rec!, [{ text: "for later", owner: true }]);
    const removed = withWorktreeLock(ctx, rec!.id, async () => {
      r.git(["worktree", "remove", "--force", ws.path]);
      r.git(["branch", "-D", ws.branch]);
      await new Promise((done) => setTimeout(done, 50));
      rec!.workspaceCleaned = ws;
      delete rec!.workspace;
    });
    if (when === "after it is gone") await removed;
    const caller = ctx.port.thread(rec!.parentThreadId)!.conv.id;
    await vi.waitFor(() => expect(existsSync(ws.path)).toBe(false));
    const info = await abandonInfo(ctx, caller, rec!.name);
    const out = tool === "stop" ? await stopByName(ctx, caller, rec!.name, true) : await mergeByName(ctx, caller, rec!.name, "abandon");
    await removed;
    expect(info).toBeUndefined();
    expect(out).toMatchObject({ text: expect.stringContaining(`Abandoned ${ws.branch}`) });
    expect(out).not.toHaveProperty("isError", true);
    expect(rec).not.toHaveProperty("workspaceCleaned");
    expect(rec).not.toHaveProperty("pending");
  });

  it("reports a commit that landed on the main checkout, with a ledger entry, and does not revert it", async () => {
    const { w, r } = await boot();
    const before = r.git(["rev-parse", "HEAD"]);
    await say(w, "spawn editor: MODE_SNEAK");
    await settled(w, 1);
    const after = r.git(["rev-parse", "HEAD"]);
    expect(after).not.toBe(before);
    await vi.waitFor(async () =>
      expect(await parentText(w)).toContain(
        `WARNING: the main checkout ${r.dir} changed while this child ran (HEAD ${before.slice(0, 9)} -> ${after.slice(0, 9)}; 0 new uncommitted files). Its work may not be in its worktree.`,
      ),
    );
    const [child] = await w.client.listChildren!(w.home);
    expect((await w.client.getLedger!(child.id)).some((e) => e.kind === "error" && e.text.startsWith("WARNING: the main checkout"))).toBe(true);
    expect(r.git(["log", "-1", "--format=%s"])).toBe("sneaky");
  });

  it("reports new uncommitted files on the main checkout too", async () => {
    const { w, r } = await boot();
    await say(w, "spawn editor: MODE_UNCOMMITTED");
    await settled(w, 1);
    await vi.waitFor(async () =>
      expect(await parentText(w)).toMatch(/WARNING: the main checkout .* changed while this child ran \(HEAD (\w+) -> \1; 1 new uncommitted files\)/),
    );
    expect(existsSync(join(r.dir, "stray.txt"))).toBe(true);
  });

  it("leaves a child without a worktree alone: brief verbatim, no section, no fence, no detection", async () => {
    const { w, s, r } = await boot();
    await say(w, `spawn editor iso=none: MODE_ABSOLUTE Repo: ${r.dir}`);
    await settled(w, 1);
    const [rec] = regOf(w).children;
    expect(rec.isolation).toBe("none");
    expect(rec.mainWatch).toBeUndefined();
    expect(s.childBriefs[0]).toBe(`MODE_ABSOLUTE Repo: ${r.dir}`);
    expect(s.childSystems[0]).not.toContain("Your working copy is");
    expect(readFileSync(join(r.dir, "direct.txt"), "utf8")).toBe("direct");
    expect(s.parentResults[0]).not.toContain("paths relative to the repo");
    expect(await parentText(w)).not.toContain("WARNING");
  });
});

describe("build order", () => {
  it("harness declares @wolfpack/memory (package dependency and tsconfig reference), as it imports it", () => {
    const pkg = JSON.parse(readFileSync(new URL("../../../../package.json", import.meta.url), "utf8"));
    const ts = JSON.parse(readFileSync(new URL("../../../../tsconfig.json", import.meta.url), "utf8"));
    expect(pkg.dependencies["@wolfpack/memory"]).toBeDefined();
    expect(ts.references.map((r: { path: string }) => r.path)).toContain("../memory");
  });
});

describe("review follow-ups", () => {
  it("the fence goes when the worktree is abandoned", async () => {
    const { w, r } = await boot();
    await say(w, "spawn editor: MODE_STRAY"); // (a clean, merged worktree is removed at settle; the stray file keeps it until the test clears it)
    await settled(w, 1);
    const ws = wsOf(regOf(w).children[0]).path;
    expect(fenceViolation(ws, join(r.dir, "x.txt"))).toContain("Refused");
    rmSync(join(ws, "stray.txt"));
    await say(w, "abandon editor");
    await vi.waitFor(() => expect(existsSync(ws)).toBe(false));
    await vi.waitFor(() => expect(fenceViolation(ws, join(r.dir, "x.txt"))).toBeUndefined());
  });

  it("unfenceRoot lifts the fence; a path named ..foo is inside, ../ is not", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "fence-")));
    try {
      mkdirSync(join(root, "wt"));
      fenceRoot(join(root, "wt"), [join(root, "main")]);
      expect(fenceViolation(join(root, "wt"), "..foo/a.txt")).toBeUndefined();
      expect(fenceViolation(join(root, "wt"), "../main/a.txt")).toContain("Refused");
      expect(bashViolation(join(root, "wt"), `ls ${join(root, "main")}`)).toContain("off-limits");
      unfenceRoot(join(root, "wt"));
      expect(fenceViolation(join(root, "wt"), "../main/a.txt")).toBeUndefined();
      expect(bashViolation(join(root, "wt"), `ls ${join(root, "main")}`)).toBeUndefined();
    } finally {
      unfenceRoot(join(root, "wt"));
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("bash refuses git -C, cd and ~ forms naming the main checkout, and allows worktree paths", async () => {
    const { w, s, r } = await boot();
    const ws0 = join(r.root, "demo"); // (worktrees live under here)
    await say(w, `spawn editor: MODE_BASH WS=${ws0}`);
    await settled(w, 1);
    const [rec] = regOf(w).children;
    expect(rec.originalBrief).toBeUndefined(); // no main path in this brief: not rewritten
    for (const i of [0, 1]) expect(s.childResults[i]).toContain("off-limits");
    expect(s.childResults[0]).toContain(wsOf(rec).path);
    expect(s.childResults[2]).not.toContain("Refused");
    expect(r.git(["log", "--format=%s"])).toBe("initial");
    expect(existsSync(join(r.dir, "z"))).toBe(false);
  });

  it("bash guard reads ~, $HOME and ${HOME} forms of an off-limits path under the home directory", () => {
    const wt = realpathSync(mkdtempSync(join(tmpdir(), "fence-")));
    const main = join(homedir(), "zz-fake-containment", "repo");
    try {
      fenceRoot(wt, [main]);
      for (const cmd of [
        "cd ~/zz-fake-containment/repo",
        "cd $HOME/zz-fake-containment/repo && ls",
        'git -C "${HOME}/zz-fake-containment/repo" commit',
        `git -C ${main} commit`,
      ])
        expect(bashViolation(wt, cmd), cmd).toContain("off-limits");
      for (const cmd of [`cd ${wt} && ls`, "ls ~/zz-fake-containment/repo-other", `ls ${join(wt, "..foo")}`])
        expect(bashViolation(wt, cmd), cmd).toBeUndefined();
    } finally {
      unfenceRoot(wt);
      rmSync(wt, { recursive: true, force: true });
    }
  });

  it("a failing main-checkout check never stops the result", async () => {
    const { w, r } = await boot();
    const dir = r.dir;
    r.git(["config", "core.fsmonitor", "false"]);
    await say(w, "spawn editor: MODE_BREAKMAIN");
    await settled(w, 1);
    expect(dir).toBeTruthy();
    expect((await w.client.getLedger!((await w.client.listChildren!(w.home))[0].id)).some((e) => e.kind === "result")).toBe(true);
  });

  it("keeps the original brief beside the rewritten one", async () => {
    const { w, r } = await boot();
    await say(w, `spawn editor: MODE_NOOP Repo: ${r.dir}`);
    await settled(w, 1);
    const [rec] = regOf(w).children;
    expect(rec.originalBrief).toBe(`MODE_NOOP Repo: ${r.dir}`);
    expect(rec.brief).not.toContain(r.dir + " ");
  });

  it("keeps the visualizer in its frames dir: refuses a cwd or worktree override, ../ and symlinked-dir writes, allows a write inside, and ignores a git repo above frames", async () => {
    const { w, s } = await boot();
    const frames = join(w.root, "frames");
    mkdirSync(frames, { recursive: true });
    // (a repo above the frames dir, like a $HOME that is a git repo: it must not become the visualizer's checkout)
    mkdirSync(join(w.root, ".git"));
    const outside = mkdtempSync(join(tmpdir(), "viz-outside-"));
    symlinkSync(outside, join(frames, "escape"));
    await say(w, "spawn visualizer cwd=/tmp: MODE_VIZ");
    await say(w, "spawn visualizer iso=worktree: MODE_VIZ");
    expect(s.parentResults[0]).toContain("pinned to its own working directory");
    expect(s.parentResults[1]).toContain("pinned to its own working directory");
    expect(await w.client.listChildren!(w.home)).toHaveLength(0);
    await say(w, "spawn visualizer: MODE_VIZ");
    await settled(w, 1);
    expect(s.childResults[0]).toContain("Refused");
    expect(s.childResults[1]).toContain("Refused");
    expect(existsSync(join(w.root, "x.html"))).toBe(false);
    expect(existsSync(join(outside, "via-link.html"))).toBe(false);
    expect(readFileSync(join(frames, "ok.html"), "utf8")).toBe("<p>fine</p>");
    rmSync(outside, { recursive: true, force: true });
  });

  it("holds the visualizer's frames dir to the frame rules: .html only, at most 2 MB after a write or an edit", async () => {
    // (at the fence seam: a 2 MB tool call in a scripted child's context ends its turn before the later steps run)
    const frames = mkdtempSync(join(tmpdir(), "viz-rules-"));
    const other = mkdtempSync(join(tmpdir(), "viz-other-"));
    fenceRoot(frames, [], { rule: frameWriteProblem });
    fenceRoot(other);
    const ran: string[] = [];
    const tool = (name: string) => fenceWriteTool({ name, execute: async (a: { path: string }) => void ran.push(`${name}:${a.path}`) });
    const call = async (name: string, root: string, args: Record<string, unknown>) =>
      (tool(name).execute as (a: unknown, api: unknown, c: unknown) => Promise<unknown>)(args, { env: { cwd: root } }, {});
    try {
      writeFileSync(join(frames, "near.html"), "<p>start</p>" + "a".repeat(1536 * 1024));
      await expect(call("write", frames, { path: "notes.txt", content: "x" })).rejects.toThrow("only .html");
      await expect(call("write", frames, { path: "big.html", content: "a".repeat(2 * 1024 * 1024 + 1) })).rejects.toThrow("2097152-byte");
      await expect(call("edit", frames, { path: "near.html", edits: [{ oldText: "<p>start</p>", newText: "b".repeat(600 * 1024) }] })).rejects.toThrow(
        "2097152-byte",
      );
      expect(ran).toEqual([]);
      await call("write", frames, { path: "fine.html", content: "<p>fine</p>" });
      await call("edit", frames, { path: "near.html", edits: [{ oldText: "<p>start</p>", newText: "<p>done</p>" }] });
      // (another fenced root keeps its own rules: a .txt is fine there)
      await call("write", other, { path: "notes.txt", content: "x" });
      expect(ran).toEqual(["write:fine.html", "edit:near.html", "write:notes.txt"]);
    } finally {
      unfenceRoot(frames);
      unfenceRoot(other);
      rmSync(frames, { recursive: true, force: true });
      rmSync(other, { recursive: true, force: true });
    }
  });

  it("still isolates a writer whose profile pins a cwd inside a git repo that is not a fenced root", async () => {
    const { w, r } = await boot();
    writeFileSync(
      join(w.root, "agent", "agents", "pinned.md"),
      `---\nname: pinned\ndescription: pinned writer\nmodel: fast\ntools: read, write, edit, bash\ncwd: ${r.dir}\n---\n\nYou are a test agent.\n`,
    );
    await say(w, "spawn pinned: MODE_QUIET");
    await settled(w, 1);
    const [rec] = regOf(w).children;
    expect(wsOf(rec).path).toContain(r.root);
    expect(existsSync(join(r.dir, "quiet.txt"))).toBe(false);
  });

  it("rewriteBrief covers $HOME and ${HOME} forms", () => {
    const home = homedir();
    const out = rewriteBrief("cd $HOME/x/repo && cd ${HOME}/x/repo/src", [`${home}/x/repo`], "/w/child");
    expect(out).toContain("cd /w/child && cd /w/child/src");
  });

  it("a warning survives a restart and is delivered with the result", async () => {
    const root = mkdtempSync(join(tmpdir(), "contain-restart-"));
    let open!: () => void;
    const first = await boot({ root, gate: new Promise<void>(() => {}) });
    const r = first.r;
    await say(first.w, "spawn editor: MODE_HOLDSNEAK");
    await vi.waitFor(() => expect(r.git(["log", "-1", "--format=%s"])).toBe("sneaky"));
    await vi.waitFor(() => expect(regOf(first.w).children[0]?.mainWatch).toBeDefined());
    await first.w.stop();
    tw = undefined;
    const second = await boot({ root, repo: r, gate: new Promise<void>((x) => (open = x)) });
    open();
    try {
      await vi.waitFor(async () => expect(await parentText(second.w)).toContain("WARNING: the main checkout"), { timeout: 8000 });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
