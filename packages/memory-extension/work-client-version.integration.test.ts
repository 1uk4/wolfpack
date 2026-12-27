/** The client id the bundled extension sends, and how task_query reports hub errors. */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import esbuild from "esbuild";
import { afterEach, describe, expect, it, vi } from "vitest";
import { extDefine } from "../../packages/cli/src/bundle.js";
import createTasksExtension from "./unified-tasks.js";

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("bundled extension client id", () => {
  it("is name/semver when the work client is built as a CommonJS bundle (no import.meta.url)", async () => {
    const here = fileURLToPath(new URL(".", import.meta.url));
    const out = mkdtempSync(join(here, ".bundle-test-"));
    dirs.push(out);
    mkdirSync(out, { recursive: true });
    await esbuild.build({
      entryPoints: [join(here, "work-client.ts")],
      outfile: join(out, "index.cjs"),
      bundle: true,
      platform: "node",
      format: "cjs",
      packages: "external",
      define: extDefine("4.5.6"),
      logLevel: "silent",
    });
    const headers: string[] = [];
    vi.stubGlobal("fetch", async (_u: string, init: RequestInit) => {
      const h = init.headers as Record<string, string>;
      headers.push(h["X-Wolfpack-Client"] ?? h["x-wolfpack-client"] ?? JSON.stringify(h));
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    });
    const { WorkClient } = createRequire(import.meta.url)(join(out, "index.cjs")) as typeof import("./work-client.js");
    await new WorkClient("http://hub/w", "tok").query({ domain: "personal" });
    expect(headers[0]).toMatch(/wolf-tools\/4\.5\.6/);
  });
});

describe("task_query on a hub error", () => {
  const run = async (status: number) => {
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(JSON.stringify({ error: status === 404 ? "no such item" : "boom", code: status === 404 ? "not_found" : "internal" }), { status }),
    );
    const den = mkdtempSync(join(tmpdir(), "work-version-den-"));
    dirs.push(den);
    vi.stubEnv("PI_SUBAGENT_AGENT", "");
    const ext = createTasksExtension(
      {},
      { wolfDen: den, wolfName: "howler", domains: ["personal"], wolfConfig: {}, env: { WORK_ENDPOINT: "http://hub/w", WORK_TOKEN: "tok" } as never },
    );
    const q = ext.tools!.find((t) => t.name === "task_query")!;
    return q.execute({ id: "work-personal-abcd123" }, { cwd: den, wolfDen: den, wolfName: "howler", conversationId: 1 } as never);
  };
  it("reports a hub 500 as an error, not as 'No work items found'", async () => {
    const r = await run(500);
    expect(JSON.stringify(r)).toMatch(/boom|500/);
    expect(JSON.stringify(r)).not.toMatch(/No work items found/);
  });
  it("still says not found for a real 404", async () => {
    const r = await run(404);
    expect(JSON.stringify(r)).toMatch(/not found|No work items found|no such item/i);
  });
});
