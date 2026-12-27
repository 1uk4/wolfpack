/** memory_consolidate reaches the hub only through the SDK, under the wolf's Bearer token; an unbuilt route names its owner feature. */
import { createServer, type Server } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Engine } from "@wolfpack/engine";
import { V1ClientError } from "@wolfpack/client";
import createMemoryExtension from "./unified.js";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanup.splice(0)) c();
});

function seed(workId?: string) {
  const den = mkdtempSync(join(tmpdir(), "memtool-"));
  cleanup.push(() => rmSync(den, { recursive: true, force: true }));
  const pool = join(den, ".memory", "pool");
  mkdirSync(pool, { recursive: true });
  const row = { timestamp: "2026-10-25 10:00", content: "Cache session lookups", ...(workId ? { work: workId } : {}), recordedAt: "2026-10-25T10:00:00Z" };
  writeFileSync(join(pool, "observations.jsonl"), JSON.stringify(row) + "\n");
  return den;
}

function consolidateTool(den: string, engine: Engine, env: Record<string, string>) {
  const mem = createMemoryExtension(
    { live: true, engine, workLog: "fold" } as never,
    { wolfDen: den, wolfName: "alpha", domains: ["demo"], wolfConfig: {}, env } as never,
  );
  const tool = mem.tools!.find((t) => t.name === "memory_consolidate")!;
  return () => tool.execute({}, { cwd: den, wolfDen: den, wolfName: "alpha", conversationId: 1 } as never);
}

const quietEngine = { call: async (_s: string, schema: { parse: (v: unknown) => unknown }) => schema.parse({ actions: [] }) } as unknown as Engine;

describe("memory_consolidate on the SDK", () => {
  async function seenWith(envFor: (port: number, creds: string) => Record<string, string>): Promise<Record<string, string | string[] | undefined>[]> {
    const seen: Record<string, string | string[] | undefined>[] = [];
    const server: Server = createServer((req, res) => {
      seen.push(req.headers);
      res.statusCode = 404;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ error: { code: "not_found", message: "no" } }));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    cleanup.push(() => server.close());
    const creds = mkdtempSync(join(tmpdir(), "memcred-"));
    cleanup.push(() => rmSync(creds, { recursive: true, force: true }));
    writeFileSync(join(creds, "wolfpack-token"), "cred-token\n");
    const port = (server.address() as { port: number }).port;
    await consolidateTool(seed("work-demo-abc1234"), quietEngine, envFor(port, creds))();
    expect(seen.length).toBeGreaterThan(0);
    return seen;
  }

  it("the explicit WORK_ENDPOINT + WORK_TOKEN pair wins over a credential, and the shared token still sends X-Wolf", async () => {
    for (const h of await seenWith((port, creds) => ({ WORK_ENDPOINT: `http://127.0.0.1:${port}`, WORK_TOKEN: "env-token", CREDENTIALS_DIRECTORY: creds }))) {
      expect(h.authorization).toBe("Bearer env-token");
      expect(h["x-wolf"]).toBe("alpha");
      expect(h["x-api-key"]).toBeUndefined();
    }
  });

  it("a per-wolf credential is the Bearer token and no X-Wolf is sent", async () => {
    for (const h of await seenWith((port, creds) => ({ WORK_ENDPOINT: `http://127.0.0.1:${port}`, CREDENTIALS_DIRECTORY: creds }))) {
      expect(h.authorization).toBe("Bearer cred-token");
      expect(h["x-wolf"]).toBeUndefined();
      expect(h["x-api-key"]).toBeUndefined();
    }
  });

  it("names the owner feature when the SDK route is unavailable", async () => {
    const engine = {
      call: async () => {
        throw new V1ClientError("unavailable", "POST /v1/kb/contributions is not served by today's hub; it lands with F9", { owner: "F9" });
      },
    } as unknown as Engine;
    const run = consolidateTool(seed(), engine, {});
    const res = await run();
    expect(res.isError).toBe(true);
    expect(res.content[0]).toMatchObject({ text: expect.stringContaining("not available yet (F9)") });
  });
});
