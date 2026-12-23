/**
 * GET /v1/threads/:id/git (work-wolfpack-nN6Dwwj): the lean git row of the new thread page, on a real wolf over a throwaway repo.
 * Seam: wolfd's route through the client. Catches wrong ahead/behind/dirty/head; misses the hub relay (hubd-threads-relay.test.ts).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { makeTempRepo, type TempRepo } from "@wolfpack/workspaces";
import { fauxAssistantMessage, fauxToolCall, type FauxResponseStep } from "../testing/scripted-model.js";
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

/** Parent: `spawn writer: <task>` spawns a child; the child answers at once. */
const step: FauxResponseStep = async (ctx) => {
  const child = JSON.stringify(ctx.messages.filter((m) => m.role === "system")).includes("You are the sub-agent");
  const last = [...ctx.messages].reverse().find((m) => m.role !== "system")!;
  const text = textOf(last.content);
  if (last.role === "toolResult") return fauxAssistantMessage(child ? "CHILD_DONE" : "ok");
  const m = !child ? /^spawn (\w+): (.*)$/s.exec(text) : null;
  if (m) return fauxAssistantMessage(fauxToolCall("subagent", { agent: m[1], task: m[2] }), { stopReason: "toolUse" });
  return fauxAssistantMessage(child ? "CHILD_RESULT" : "ok");
};

async function boot(withRepo: boolean) {
  if (withRepo) repo = makeTempRepo("demo");
  const w = await startTestWolf({
    script: Array.from({ length: 30 }, () => step),
    ...(repo ? { workspace: repo.dir, yaml: `worktree:\n  root: ${repo.root}\n` } : {}),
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

describe("thread git row", () => {
  it("a wolf outside a repo answers worktree:null; an unknown thread is not_found", async () => {
    const w = await boot(false);
    expect(await w.client.v1.threads.git({ path: { id: w.home } })).toEqual({ worktree: null });
    await expect(w.client.v1.threads.git({ path: { id: "nope/nope" } })).rejects.toMatchObject({ code: "not_found" });
  });

  it("a clean checkout is not dirty and its head is the last commit", async () => {
    const w = await boot(true);
    const head = repo!.git(["rev-parse", "HEAD"]);
    expect(await w.client.v1.threads.git({ path: { id: w.home } })).toEqual({
      branch: "main",
      ahead: 0,
      behind: 0,
      dirty: false,
      changed: 0,
      head: { sha: head, subject: "initial" },
    });
  });

  it("a dirty checkout counts changed files, tracked and untracked", async () => {
    const w = await boot(true);
    writeFileSync(join(repo!.dir, "README.md"), "# changed\n");
    writeFileSync(join(repo!.dir, "new.txt"), "x\n");
    expect(await w.client.v1.threads.git({ path: { id: w.home } })).toMatchObject({ dirty: true, changed: 2 });
  });

  it("a feature worktree reports its base and the commits ahead of it", async () => {
    const w = await boot(true);
    const feature = (await w.client.createThread!("testwolf", { kind: "feature", workItemId: "work-wolfpack-feat0001" })).id;
    await w.client.submit(feature, "spawn writer: hi", { whenBusy: "reject" });
    for await (const _ of w.client.watchTurn(feature));
    const ws = (await w.client.getThread(feature)).workspace!;
    const sha = repo!.commitFile("a.txt", "one\n", "add a", ws.path);
    expect(await w.client.v1.threads.git({ path: { id: feature } })).toEqual({
      branch: ws.branch,
      base: "main",
      ahead: 1,
      behind: 0,
      dirty: false,
      changed: 0,
      head: { sha, subject: "add a" },
    });
  });
});
