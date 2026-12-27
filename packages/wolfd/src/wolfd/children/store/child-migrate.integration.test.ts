/**
 * subagents.json -> child-threads.json: the one-time, idempotent, crash-safe migration, alone (fixtures on disk) and on a
 * real wolf (boot, recover, list, resume).
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fileChildStore } from "./child-store-file.js";
import { childThreadStore, childThreadsFile } from "./child-threads-store.js";
import { migrateSubagents } from "./child-migrate.js";
import type { ChildRecord } from "./subagent-store.js";
import { fauxAssistantMessage, fauxToolCall, type FauxResponseStep } from "../../testing/scripted-model.js";
import { startTestWolf, type TestWolf } from "../../testing/test-wolf.js";

let tw: TestWolf | undefined;
const dirs: string[] = [];
afterEach(async () => {
  await tw?.stop();
  tw = undefined;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const newDir = () => {
  const d = mkdtempSync(join(tmpdir(), "subagent-migrate-"));
  dirs.push(d);
  return d;
};
const wolfd = (den: string, f = "") => join(den, "wolfd", f);
const rec = (id: string, over: Partial<ChildRecord> = {}): ChildRecord => ({
  id,
  conversationId: `c-${id}`,
  ownerTaskId: "",
  parentThreadId: "w/home",
  agent: "tester",
  name: id.split("/").pop()!,
  brief: "b",
  tier: "smart",
  cwd: "",
  isolation: "none",
  state: "done",
  startedAt: "2026-12-01T10:00:00.000Z",
  runStartedAt: "2026-12-01T10:00:00.000Z",
  tokens: 10,
  outbox: [],
  ...over,
});
/** queued, running (resuming), waiting (an outbox), done. */
const fixture = (): ChildRecord[] => [
  rec("w/sub-q", { state: "queued", queuedSeq: 4, pending: ["later"] }),
  rec("w/sub-r", { state: "running", resuming: { at: 3 }, taskId: "work-x-1" }),
  rec("w/sub-w", { state: "waiting", outbox: [{ n: 1, id: "w.1", text: "question?" }] }),
  rec("w/sub-d", { state: "done", finishedAt: "2026-12-01T10:30:00.000Z", tokens: 99 }),
];
const writeOld = (den: string, children: ChildRecord[]) => {
  mkdirSync(wolfd(den), { recursive: true });
  writeFileSync(wolfd(den, "subagents.json"), JSON.stringify({ children }, null, 2));
};
const names = (den: string, prefix: string) => readdirSync(wolfd(den)).filter((f) => f.startsWith(prefix));

describe("migrateSubagents", () => {
  it("moves queued, running, waiting and done records into child-threads.json and renames the old file", () => {
    const den = newDir();
    writeOld(den, fixture());
    migrateSubagents(den);
    expect(childThreadStore(den).load()).toEqual(fixture());
    expect(existsSync(wolfd(den, "subagents.json"))).toBe(false);
    expect(existsSync(wolfd(den, "subagents.json.migrated"))).toBe(true);
  });

  it("is a no-op without subagents.json, and idempotent when run twice", () => {
    const den = newDir();
    migrateSubagents(den);
    expect(existsSync(childThreadsFile(den))).toBe(false);
    writeOld(den, fixture());
    migrateSubagents(den);
    const once = readFileSync(childThreadsFile(den), "utf8");
    migrateSubagents(den);
    expect(readFileSync(childThreadsFile(den), "utf8")).toBe(once);
    expect(names(den, "subagents.json")).toEqual(["subagents.json.migrated"]);
  });

  it("after a crash between the write and the rename, a child already stored stays as stored and the rest are added", () => {
    const den = newDir();
    writeOld(den, fixture()); // stale: still says w/sub-r is running
    childThreadStore(den).save([rec("w/sub-r", { state: "done", finishedAt: "2026-12-01T10:40:00.000Z" })]);
    migrateSubagents(den);
    const got = childThreadStore(den).load();
    expect(got.map((c) => [c.id, c.state])).toEqual([
      ["w/sub-r", "done"],
      ["w/sub-q", "queued"],
      ["w/sub-w", "waiting"],
      ["w/sub-d", "done"],
    ]);
    expect(existsSync(wolfd(den, "subagents.json"))).toBe(false);
    expect(existsSync(wolfd(den, "subagents.json.migrated"))).toBe(true);
  });

  it("when .migrated already exists the rename goes to a timestamped name and the old one is untouched", () => {
    const den = newDir();
    mkdirSync(wolfd(den), { recursive: true });
    writeFileSync(wolfd(den, "subagents.json.migrated"), "OLD");
    writeOld(den, fixture());
    migrateSubagents(den);
    expect(readFileSync(wolfd(den, "subagents.json.migrated"), "utf8")).toBe("OLD");
    expect(names(den, "subagents.json.migrated-")).toHaveLength(1);
    expect(existsSync(wolfd(den, "subagents.json"))).toBe(false);
  });

  it("quarantines a corrupt subagents.json: no crash, nothing migrated", () => {
    const den = newDir();
    mkdirSync(wolfd(den), { recursive: true });
    writeFileSync(wolfd(den, "subagents.json"), "{ not json");
    const errors: unknown[] = [];
    expect(() => migrateSubagents(den, (e) => errors.push(e))).not.toThrow();
    expect(names(den, "subagents.json.corrupt")).toHaveLength(1);
    expect(existsSync(wolfd(den, "subagents.json"))).toBe(false);
    expect(existsSync(childThreadsFile(den))).toBe(false);
    expect(errors).toHaveLength(1);
    expect(fileChildStore(den).load()).toEqual([]);
  });
});

// ------------------------------------------------------------------ on a real wolf

const PROFILE = "---\nname: tester\ndescription: A scripted test agent\nmodel: fast\ntools: read, grep\n---\n\nYou are a test agent. Do what the brief says.\n";
const step: FauxResponseStep = (ctx) => {
  const system = JSON.stringify(ctx.messages.filter((m) => m.role === "system"));
  const last = ctx.messages[ctx.messages.length - 1];
  const text =
    typeof last.content === "string"
      ? last.content
      : (last.content as Array<{ type: string; text?: string }>).map((b) => (b.type === "text" ? (b.text ?? "") : "")).join("");
  if (system.includes("You are the sub-agent")) return fauxAssistantMessage(`CHILD_RESULT(${text.slice(0, 30)})`);
  if (last.role === "toolResult") return fauxAssistantMessage("ok");
  const spawn = /^spawn: (.*)$/s.exec(text);
  if (spawn) return fauxAssistantMessage(fauxToolCall("subagent", { agent: "tester", task: spawn[1] } as never), { stopReason: "toolUse" });
  const msg = /^message\[(\w+)\]: (.*)$/s.exec(text);
  if (msg) return fauxAssistantMessage(fauxToolCall("subagent_message", { name: msg[1], message: msg[2] } as never), { stopReason: "toolUse" });
  return fauxAssistantMessage("parent saw it");
};
async function boot(root: string): Promise<TestWolf> {
  mkdirSync(join(root, "agent", "agents"), { recursive: true });
  writeFileSync(join(root, "agent", "agents", "tester.md"), PROFILE);
  return startTestWolf({ script: Array.from({ length: 40 }, () => step), root });
}
const say = async (w: TestWolf, text: string) => {
  await w.client.submit(w.home, text, { whenBusy: "reject" });
  for await (const _ of w.client.watchTurn(w.home));
};
const parentSaw = (w: TestWolf, n: number) =>
  vi.waitFor(
    async () => {
      const d = await w.client.getThread(w.home);
      expect(d.busy).toBe(false);
      expect(d.messages.filter((m) => m.role === "user" && m.text.startsWith('Sub-agent "tester" completed'))).toHaveLength(n);
    },
    { timeout: 8000 },
  );

describe("boot over an old subagents.json", () => {
  it("lists the children as before, moves the file, and a finished child still resumes", async () => {
    const root = newDir();
    tw = await boot(root);
    await say(tw, "spawn: first");
    await parentSaw(tw, 1);
    const [real] = await tw.client.listChildren!(tw.home);
    const den = tw.wolf.config.den;
    const stored = [...childThreadStore(den).load(), ...fileChildStore(den).load()].find((c) => c.id === real.id)!;
    await tw.stop();
    tw = undefined;

    // an old wolfd's file: the real finished child plus a waiting one with an outbox
    rmSync(childThreadsFile(den), { force: true });
    rmSync(wolfd(den, "subagents.json"), { force: true });
    const waiting = rec("testwolf/sub-w", { state: "waiting", outbox: [{ n: 1, id: "w.1", text: "question?" }], parentThreadId: "testwolf/home" });
    writeOld(den, [stored, waiting]);

    tw = await boot(root);
    const after = await tw.client.listChildren!(tw.home);
    expect(after.find((c) => c.id === real.id)).toMatchObject({ state: "done", title: "tester", parentThreadId: tw.home });
    expect(existsSync(wolfd(den, "subagents.json"))).toBe(false);
    expect(existsSync(wolfd(den, "subagents.json.migrated"))).toBe(true);
    expect(
      childThreadStore(den)
        .load()
        .map((c) => c.id)
        .sort(),
    ).toEqual([real.id, "testwolf/sub-w"].sort());
    await say(tw, "message[tester]: again");
    await parentSaw(tw, 2);
  });
});
