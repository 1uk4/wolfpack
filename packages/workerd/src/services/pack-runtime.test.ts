import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PackFileSchema, type PackFile } from "@wolfpack/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPackRuntime } from "./pack-runtime.js";

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const c of cleanup.splice(0)) c();
});

const pack = PackFileSchema.parse({
  version: 1,
  revision: 1,
  pack: { id: "demo", name: "Demo pack", owner: "owner" },
  machines: { mac: { roles: ["worker"] } },
  wolves: { alpha: { machine: "mac" } },
});
const hubFetch = (async (_url: unknown, init?: RequestInit) => {
  const none = (init?.headers as Record<string, string> | undefined)?.["if-none-match"];
  if (none === '"e1.1"') return new Response(null, { status: 304, headers: { etag: '"e1.1"' } });
  return new Response(JSON.stringify({ pack }), { status: 200, headers: { etag: '"e1.1"' } });
}) as typeof fetch;

describe("createPackRuntime", () => {
  it("re-applies the current pack when local.yaml alone changes (prev = the same pack, so no restart-class key differs), and not when it is unchanged", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pack-rt-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(join(dir, "local.yaml"), "version: 1\nmachine: mac\n");
    const calls: Array<[PackFile, PackFile | undefined]> = [];
    const rt = createPackRuntime({
      hubUrl: "http://hub.invalid",
      token: "t",
      stateDir: dir,
      fetch: hubFetch,
      intervalMs: 60_000,
      localPollMs: 10,
      onChange: (p, prev) => void calls.push([p, prev]),
    });
    rt.start();
    cleanup.push(() => rt.stop());
    await vi.waitFor(() => expect(calls).toHaveLength(1)); // the first sync: prev undefined
    expect(calls[0]![1]).toBeUndefined();
    await new Promise((r) => setTimeout(r, 60));
    expect(calls).toHaveLength(1); // local.yaml unchanged: nothing more

    writeFileSync(join(dir, "local.yaml"), "version: 1\nmachine: mac\ncwd:\n  alpha: /work/alpha\n");
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]![1]).toBe(calls[1]![0]);
  });
});
