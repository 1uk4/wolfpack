/**
 * Header git tree on a real wolf (startTestWolf) over a throwaway repo (makeTempRepo): summaries carry the workspace
 * (home, feature, subagent), the status route reports dirty / ahead / commits / children, and a non-git wolf has none.
 */
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeTempRepo, type TempRepo } from "@wolfpack/workspaces";
import { fauxAssistantMessage, fauxToolCall, type FauxResponseStep } from "../testing/scripted-model.js";
import { loadThreads, saveThread } from "../threads/threads.js";
import { startTestWolf, type TestWolf } from "../testing/test-wolf.js";

let tw: TestWolf | undefined;
let repo: TempRepo | undefined;
afterEach(async () => {
  await tw?.stop();
  tw = undefined;
  repo?.cleanup();
  repo = undefined;
});

const textOf = (c: unknown): string =>
  typeof c === "string" ? c : (c as Array<{ type: string; text?: string }>).map((b) => (b.type === "text" ? (b.text ?? "") : "")).join("");
const real = (p: string) => realpathSync.native(p);

/** Parent: `spawn writer: <task>`. Child: `SLOW` waits for the gate, else answers at once. */
function scripted(gate: Promise<void>) {
  const step: FauxResponseStep = async (ctx, options) => {
    const child = JSON.stringify(ctx.messages.filter((m) => m.role === "system")).includes("You are the sub-agent");
    const last = [...ctx.messages].reverse().find((m) => m.role !== "system")!;
    const text = textOf(last.content);
    if (last.role === "toolResult") return fauxAssistantMessage(child ? "CHILD_DONE" : "ok");
    if (!child) {
      const m = /^spawn (\w+): (.*)$/s.exec(text);
      if (m) return fauxAssistantMessage(fauxToolCall("subagent", { agent: m[1], task: m[2] }), { stopReason: "toolUse" });
      return fauxAssistantMessage("ok");
    }
    if (text.includes("SLOW")) {
      await Promise.race([gate, new Promise<void>((r) => options?.signal?.addEventListener("abort", () => r()))]);
      return fauxAssistantMessage("slow done");
    }
    return fauxAssistantMessage("CHILD_RESULT");
  };
  return step;
}

async function boot(withRepo: boolean, gate: Promise<void> = Promise.resolve(), workspaceYaml?: string, wolfDir?: (r: TempRepo) => string) {
  if (withRepo) repo = makeTempRepo("demo");
  if (repo && workspaceYaml) writeFileSync(join(repo.dir, "workspace.yaml"), workspaceYaml);
  const w = await startTestWolf({
    script: Array.from({ length: 30 }, () => scripted(gate)),
    ...(repo ? { workspace: wolfDir ? wolfDir(repo) : repo.dir, yaml: `worktree:\n  root: ${repo.root}\nworkspaces: [${basename(repo.dir)}]\n` } : {}),
  });
  const dir = join(w.root, "agent", "agents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "writer.md"),
    "---\nname: writer\ndescription: scripted writer\nmodel: fast\ntools: read, write, bash\n---\n\nYou are a test agent.\n",
  );
  tw = w;
  return w;
}

const say = async (w: TestWolf, text: string, id: string) => {
  await w.client.submit(id, text, { whenBusy: "reject" });
  for await (const _ of w.client.watchTurn(id));
};

describe("workspace on summaries", () => {
  it("home: repo and current branch, no base, not a worktree (list, create and detail agree)", async () => {
    const w = await boot(true);
    const expected = { repo: "demo", toplevel: real(repo!.dir), branch: "main", path: real(repo!.dir), isWorktree: false };
    const home = (await w.client.listThreads("testwolf")).find((t) => t.kind === "home")!;
    expect(home.workspace).toEqual(expected);
    expect((await w.client.getThread(w.home)).workspace).toEqual(expected);
    expect((await w.client.createThread!("testwolf", { kind: "home" })).workspace).toEqual(expected);
  });

  it("feature and subagent: worktree branches, base = where each was cut from; the status route reports dirty, ahead, commits, children", async () => {
    let open!: () => void;
    const w = await boot(true, new Promise<void>((r) => (open = r)));
    const feature = (await w.client.createThread!("testwolf", { kind: "feature", workItemId: "work-wolfpack-feat0001" })).id;
    // Before its first worktree spawn a feature thread works in the wolf's checkout.
    expect((await w.client.getThread(feature)).workspace).toMatchObject({ branch: "main", isWorktree: false });

    await say(w, "spawn writer: SLOW", feature);
    const branch = "feat/eat0001-work-wolfpack-feat0001";
    const fws = (await w.client.getThread(feature)).workspace!;
    expect(fws).toMatchObject({ repo: "demo", base: "main", branch, isWorktree: true });
    expect(fws.path).toBe(join(real(repo!.root), "demo", branch.replace("/", "-")));

    const [kid] = await vi.waitFor(async () => {
      const k = await w.client.listChildren!(feature);
      expect(k).toHaveLength(1);
      return k;
    });
    expect(kid.workspace).toMatchObject({ base: branch, isWorktree: true });
    expect(kid.workspace!.branch).toMatch(/^feat\/eat0001-work-wolfpack-feat0001--writer/);

    repo!.commitFile("a.txt", "one\n", "add a", fws.path);
    writeFileSync(join(fws.path, "README.md"), "# changed\n");
    writeFileSync(join(fws.path, "new.txt"), "x\n");
    const st = await w.client.v1.threads.workspaceStatus({ path: { id: feature } });
    expect(st).toMatchObject({ branch, ahead: 1, behind: 0 });
    expect(st.dirty).toEqual(
      expect.arrayContaining([
        { path: "README.md", status: " M" },
        { path: "new.txt", status: "??" },
      ]),
    );
    expect(st.commits.map((c) => c.subject)).toEqual(["add a", "initial"]);
    expect(st.commits[0]!.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(st.children).toEqual([{ threadId: kid.id, name: kid.title, branch: kid.workspace!.branch, path: kid.workspace!.path }]);

    const kst = await w.client.v1.threads.workspaceStatus({ path: { id: kid.id } });
    expect(kst).toMatchObject({ branch: kid.workspace!.branch, ahead: 0, behind: 1, dirty: [], children: [] });
    open();
  });
});

describe("branch tree", () => {
  it("lists home, a feature with its live thread and work item, its task branch, an ahead branch and a merged one", async () => {
    let open!: () => void;
    const w = await boot(true, new Promise<void>((r) => (open = r)));
    const feature = (await w.client.createThread!("testwolf", { kind: "feature", workItemId: "work-wolfpack-feat0001" })).id;
    await say(w, "spawn writer: SLOW", feature);
    const fbranch = "feat/eat0001-work-wolfpack-feat0001";
    const fws = (await w.client.getThread(feature)).workspace!;
    repo!.commitFile("a.txt", "one\n", "add a", fws.path);
    repo!.git(["branch", "feat/Merged1-done"]);
    repo!.git(["branch", "feat/Ahead01-more"]);
    repo!.git(["worktree", "add", "-q", join(repo!.base, "ahead"), "feat/Ahead01-more"]);
    repo!.commitFile("b.txt", "two\n", "add b", join(repo!.base, "ahead"));
    repo!.commitFile("c.txt", "three\n", "home moves");

    const id = basename(repo!.dir); // the wolf's workspace id: the directory name when no workspace.yaml names it
    await expect(w.client.v1.workspaces.branches({ path: { id: "someone-else" } })).rejects.toMatchObject({ code: "not_found" });
    const tree = await w.client.v1.workspaces.branches({ path: { id: id } });
    expect(tree).toMatchObject({ workspace: id, home: "main" });
    const by = Object.fromEntries(tree.branches.map((b) => [b.name, b]));
    expect(by["main"]).toMatchObject({ kind: "home", parent: null, merged: false });
    expect(by[fbranch]).toMatchObject({ kind: "feature", parent: "main", ahead: 1, behind: 1, merged: false, path: fws.path, thread: feature });
    const task = tree.branches.find((b) => b.kind === "task")!;
    expect(task).toMatchObject({ parent: fbranch, ahead: 0, behind: 1 });
    expect(task.name).toMatch(/^feat\/eat0001-work-wolfpack-feat0001--writer/);
    expect(by["feat/Merged1-done"]).toMatchObject({
      kind: "feature",
      parent: "main",
      ahead: 0,
      behind: 1,
      merged: true,
      path: null,
      workId: `work-${id}-Merged1`,
    });
    expect(by["feat/Ahead01-more"]).toMatchObject({ ahead: 1, merged: false, workId: `work-${id}-Ahead01` });
    open();
  });
});

describe("branch tree: parent and stale threads", () => {
  const branches = async (w: TestWolf) =>
    Object.fromEntries((await w.client.v1.workspaces.branches({ path: { id: basename(repo!.dir) } })).branches.map((b) => [b.name, b]));
  const rebase = (w: TestWolf, id: string, workspaceBase: string) => {
    const den = join(w.root, "den");
    saveThread(den, { ...loadThreads(den).find((s) => s.id === id)!, workspaceBase });
  };

  it("a feature row's parent is the thread's base when that is a known branch, else the home branch", async () => {
    const w = await boot(true);
    const a = (await w.client.createThread!("testwolf", { kind: "feature", workItemId: "work-wolfpack-feat0001", firstPrompt: "go", openerThreadId: w.home }))
      .id;
    const b = (await w.client.createThread!("testwolf", { kind: "feature", workItemId: "work-wolfpack-feat0002", firstPrompt: "go", openerThreadId: w.home }))
      .id;
    for await (const _ of w.client.watchTurn(a));
    for await (const _ of w.client.watchTurn(b));
    const abranch = (await w.client.getThread(a)).workspace!.branch;
    const bbranch = (await w.client.getThread(b)).workspace!.branch;
    rebase(w, b, abranch);
    expect((await branches(w))[bbranch]!.parent).toBe(abranch);
    rebase(w, b, "no/such-branch");
    expect((await branches(w))[bbranch]!.parent).toBe("main");
  });

  it("a row loses its thread when the thread is archived or its worktree is gone, and keeps the branch", async () => {
    const w = await boot(true);
    const a = (await w.client.createThread!("testwolf", { kind: "feature", workItemId: "work-wolfpack-feat0001", firstPrompt: "go", openerThreadId: w.home }))
      .id;
    const b = (await w.client.createThread!("testwolf", { kind: "feature", workItemId: "work-wolfpack-feat0002", firstPrompt: "go", openerThreadId: w.home }))
      .id;
    for await (const _ of w.client.watchTurn(a));
    for await (const _ of w.client.watchTurn(b));
    const wa = (await w.client.getThread(a)).workspace!;
    const wb = (await w.client.getThread(b)).workspace!;
    expect((await branches(w))[wa.branch]!.thread).toBe(a);
    await w.client.v1.threads.archive({ path: { id: a } });
    rmSync(wb.path, { recursive: true, force: true });
    expect(existsSync(wb.path)).toBe(false);
    const by = await branches(w);
    expect(by[wa.branch]).toBeDefined();
    expect(by[wa.branch]!.thread).toBeUndefined();
    expect(by[wb.branch]).toBeDefined();
    expect(by[wb.branch]!.thread).toBeUndefined();
  });
});

describe("branch tree of a wolf on a feature-line checkout", () => {
  it("the wolf's checked-out branch is the home row (not HEAD) and carries the home thread", async () => {
    let wt = "";
    const w = await boot(true, undefined, undefined, (r) => {
      wt = join(r.base, "line");
      r.git(["worktree", "add", "-q", "-b", "home/line", wt]);
      r.git(["checkout", "-q", "--detach"]); // the main checkout is detached: the old lookup answered "HEAD"
      return wt;
    });
    const tree = await w.client.v1.workspaces.branches({ path: { id: basename(wt) } });
    expect(tree.home).toBe("home/line");
    const by = Object.fromEntries(tree.branches.map((b) => [b.name, b]));
    expect(by["home/line"]).toMatchObject({ kind: "home", parent: null, thread: w.home });
  });
});

describe("no git", () => {
  it("a folder-adapter workspace.yaml hides the git state even inside a repo", async () => {
    const w = await boot(
      true,
      undefined,
      "version: 1\nname: alpha\nadapter: { kind: folder }\nkinds:\n  - { name: chore, role: unit }\nstages:\n  - { name: todo, phase: open }\n  - { name: finished, phase: done }\n  - { name: dropped, phase: closed }\n",
    );
    expect((await w.client.getThread(w.home)).workspace).toBeUndefined();
    await expect(w.client.v1.threads.workspaceStatus({ path: { id: w.home } })).rejects.toMatchObject({ code: "not_found" });
    await expect(w.client.v1.workspaces.branches({ path: { id: "alpha" } })).rejects.toMatchObject({ code: "not_found" });
  });
  it("a wolf outside a repo reports no workspace and the status route is not_found", async () => {
    const w = await boot(false);
    expect((await w.client.getThread(w.home)).workspace).toBeUndefined();
    expect((await w.client.listThreads("testwolf")).every((t) => t.workspace === undefined)).toBe(true);
    await expect(w.client.v1.threads.workspaceStatus({ path: { id: w.home } })).rejects.toMatchObject({ code: "not_found" });
    await expect(w.client.v1.threads.workspaceStatus({ path: { id: "nope/nope" } })).rejects.toMatchObject({ code: "not_found" });
  });
});
