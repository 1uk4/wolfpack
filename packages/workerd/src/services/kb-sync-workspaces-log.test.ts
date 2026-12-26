import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { KbSync } from "@wolfpack/kb-store/sync";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("kb sync workspaces.json refresh logging", () => {
  it("logs the first failure, then at most once per 10 minutes even when the message changes, then one recovered line", async () => {
    const mirrorDir = mkdtempSync(join(tmpdir(), "kbws-"));
    dirs.push(mirrorDir);
    let clock = 1_000_000;
    let n = 0;
    let healthy = false;
    const fetchImpl = (async (u: string) => {
      const path = new URL(u).pathname;
      if (path === "/v1/workspaces")
        return healthy
          ? new Response(JSON.stringify({ items: [{ id: "alpha", name: "alpha", revision: null }], next: null }), { status: 200 })
          : new Response(`boom ${++n}`, { status: 503 });
      if (path.endsWith("/changes"))
        return new Response(
          JSON.stringify({ status: "ok", domain: "personal", epoch: "e1", since: 1, revision: 1, truncated: false, files: [], deletes: [] }),
          { status: 200 },
        );
      return new Response(JSON.stringify({ domain: "personal", epoch: "e1", revision: 1, files: [], deletes: [], pending: [] }), { status: 200 });
    }) as unknown as typeof fetch;
    const logs: string[] = [];
    const s = new KbSync({
      hubUrl: "http://hub.invalid",
      token: "t",
      mirrorDir,
      layout: "base",
      fetchImpl,
      pollMs: 0,
      baseMs: 10,
      capMs: 20,
      now: () => clock,
      log: (m) => logs.push(m),
    });
    const pass = async () => {
      s.syncAll();
      await s.idle();
      await new Promise((r) => setTimeout(r, 50));
    };
    const ws = () => logs.filter((m) => m.includes("workspaces.json"));
    s.start();
    s.setGranted(["personal"]);
    await pass();
    await pass();
    await pass();
    expect(ws()).toHaveLength(1); // changing message text does not log again
    clock += 11 * 60_000;
    await pass();
    expect(ws()).toHaveLength(2);
    healthy = true;
    await pass();
    expect(ws()).toHaveLength(3);
    expect(ws()[2]).toMatch(/recovered/);
    await pass();
    expect(ws()).toHaveLength(3);
    s.stop();
  });
});
