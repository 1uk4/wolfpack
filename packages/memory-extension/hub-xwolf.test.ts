/** Decision 0043 for the hub-targeted calls of task_claim / task_release: X-Wolf only on the shared token, never with a per-wolf one. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import createTasksExtension from "./unified-tasks.js";

const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

/** Runs task_claim and task_release against a stub hub and returns the headers each request carried. */
async function headersSent(env: Record<string, string>): Promise<Record<string, string>[]> {
  const den = mkdtempSync(join(tmpdir(), "hubxwolf-"));
  dirs.push(den);
  const seen: Record<string, string>[] = [];
  vi.stubGlobal("fetch", async (_u: string, init: { headers: Record<string, string> }) => {
    seen.push(init.headers);
    return new Response(JSON.stringify({ error: { code: "not_found", message: "no" } }), { status: 404 });
  });
  const ext = createTasksExtension(
    { kbRoots: { kbBase: join(den, "kb"), opsRoot: join(den, "ops"), denLocal: join(den, "kbl") } } as never,
    { wolfDen: den, wolfName: "wolf-a", domains: ["demo"], wolfConfig: {}, env: { PATH: process.env.PATH, PI_SUBAGENT_AGENT: "", ...env } } as never,
  );
  for (const tool of ["task_claim", "task_release"]) {
    await ext
      .tools!.find((t) => t.name === tool)!
      .execute({ id: "work-demo-abcd123" } as never, { cwd: den, wolfDen: den, wolfName: "wolf-a", conversationId: 1 } as never);
  }
  return seen;
}

describe("a filed request the hub fails", () => {
  it("keeps the hub's error code in the text the wolf sees", async () => {
    const den = mkdtempSync(join(tmpdir(), "hubreq-"));
    dirs.push(den);
    const item = { id: "work-demo-abcd123", title: "A", kind: "task", stage: "live", domain: "demo", dependsOn: [] };
    vi.stubGlobal("fetch", async (_u: string, init: { method?: string }) =>
      init.method === "POST"
        ? new Response(JSON.stringify({ error: { code: "store_down", message: "disk gone" } }), { status: 500 })
        : new Response(JSON.stringify({ item }), { status: 200 }),
    );
    const ext = createTasksExtension(
      { kbRoots: { kbBase: join(den, "kb"), opsRoot: join(den, "ops"), denLocal: join(den, "kbl") } } as never,
      {
        wolfDen: den,
        wolfName: "wolf-a",
        domains: ["demo"],
        wolfConfig: {},
        env: { PATH: process.env.PATH, PI_SUBAGENT_AGENT: "", WORK_ENDPOINT: "http://hub.example", WORK_TOKEN: "shared" },
      } as never,
    );
    const r = (await ext
      .tools!.find((t) => t.name === "task_stage")!
      .execute({ id: "work-demo-abcd123", to: "archived" } as never, { cwd: den, wolfDen: den, wolfName: "wolf-a", conversationId: 1 } as never)) as {
      content: { text: string }[];
      isError?: boolean;
    };
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain("the hub did not take the request (server_error): disk gone"); // the SDK's code for a 5xx
  });
});

describe("hub claim and release identity", () => {
  it("send X-Wolf on the shared token and none with a per-wolf token", async () => {
    const shared = await headersSent({ WORK_ENDPOINT: "http://hub.example", WORK_TOKEN: "shared" });
    expect(shared.length).toBeGreaterThan(0);
    for (const h of shared) expect(h["X-Wolf"]).toBe("wolf-a");

    const cred = mkdtempSync(join(tmpdir(), "hubxwolf-cred-"));
    dirs.push(cred);
    writeFileSync(join(cred, "wolfpack-token"), "own-tok\n");
    const own = await headersSent({ WORK_ENDPOINT: "http://hub.example", CREDENTIALS_DIRECTORY: cred });
    expect(own.length).toBeGreaterThan(0);
    for (const h of own) {
      expect(h.Authorization).toBe("Bearer own-tok");
      expect(Object.keys(h).map((k) => k.toLowerCase())).not.toContain("x-wolf");
    }
  });
});
