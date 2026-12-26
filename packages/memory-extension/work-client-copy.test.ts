/** Offline reads and writes against workerd's local work copy (F12 task 7). The copy files below are written literally in workerd's layout. */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkClient, WorkQueuedError } from "./work-client.js";
import createTasksExtension from "./unified-tasks.js";

const ID = "work-personal-abcd123";
const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});
const tmp = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), p));
  dirs.push(d);
  return d;
};

function copyDir(syncedAt: number): string {
  const dir = tmp("work-copy-");
  mkdirSync(join(dir, "items"));
  const item = { id: ID, kind: "feature", domain: "personal", title: "Alpha plan", stage: "approved", assignee: "ranger" };
  writeFileSync(join(dir, "items", `${ID}.json`), JSON.stringify({ id: ID, etag: "e1.7", item, body: "b" }));
  writeFileSync(join(dir, "index.json"), JSON.stringify({ version: 1, syncedAt, items: { [ID]: "e1.7" } }));
  vi.stubEnv("WORKERD_WORK_COPY_DIR", dir);
  return dir;
}

const hubDown = () =>
  vi.stubGlobal("fetch", async () => {
    throw new TypeError("fetch failed");
  });

async function taskQuery(args: Record<string, unknown>) {
  const den = tmp("work-copy-den-");
  vi.stubEnv("PI_SUBAGENT_AGENT", "");
  const ext = createTasksExtension(
    {},
    { wolfDen: den, wolfName: "ranger", domains: ["personal"], wolfConfig: {}, env: { WORK_ENDPOINT: "http://hub/w", WORK_TOKEN: "tok" } as never },
  );
  const tool = ext.tools!.find((t) => t.name === "task_query")!;
  return tool.execute(args, { cwd: den, wolfDen: den, wolfName: "ranger", conversationId: 1 } as never);
}

describe("offline task_query and writes", () => {
  it("task_query answers from the local copy and says how old it is", async () => {
    copyDir(Date.now() - 5 * 60_000);
    hubDown();
    const r = await taskQuery({ domain: "personal" });
    const text = r.content[0].text as string;
    expect(text).toContain("Alpha plan");
    expect(text).toMatch(/from local copy, 5 min old/);
    expect(text).not.toMatch(/STALE/);
  });

  it("flags a copy older than the configured age as stale", async () => {
    copyDir(Date.now() - 3 * 3_600_000);
    vi.stubEnv("WORKERD_WORK_COPY_STALE_MS", String(2 * 3_600_000));
    hubDown();
    const text = (await taskQuery({ domain: "personal" })).content[0].text as string;
    expect(text).toMatch(/from local copy, 3 h old; STALE/);
  });

  it("a write made offline records the copy's etag as If-Match, and the replay sends it as a replay", async () => {
    copyDir(Date.now());
    hubDown();
    const outbox = join(tmp("work-copy-box-"), "ob");
    const c = new WorkClient("http://hub/w", "tok", 3000, outbox);
    await expect(c.retitle(ID, "while down")).rejects.toBeInstanceOf(WorkQueuedError);
    const queued = readdirSync(outbox).filter((f) => f.endsWith(".json"));
    expect(JSON.parse(readFileSync(join(outbox, queued[0]!), "utf8")).ifMatch).toBe("e1.7");

    const seen: Array<Record<string, string>> = [];
    vi.stubGlobal("fetch", async (_u: string, init: RequestInit) => {
      seen.push(init.headers as Record<string, string>);
      return new Response(JSON.stringify({ item: { id: ID, title: "t", kind: "feature", stage: "approved", domain: "personal" } }), { status: 200 });
    });
    await c.flush();
    expect(seen).toHaveLength(1);
    expect(seen[0]!["If-Match"]).toBe("e1.7");
    expect(seen[0]!["Wolfpack-Replay"]).toBe("1");
  });
});
