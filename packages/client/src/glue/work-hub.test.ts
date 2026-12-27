import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { wolfToken } from "../runtime/node.js";
import { workHub } from "./work-hub.js";

let dir: string | undefined;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
  vi.unstubAllGlobals();
});

function credDir(token: string): string {
  dir = mkdtempSync(join(tmpdir(), "wolf-token-"));
  writeFileSync(join(dir, "wolfpack-token"), `${token}\n`);
  return dir;
}

describe("wolfToken", () => {
  it("the explicit WORK_ENDPOINT + WORK_TOKEN pair wins over a credential and is the shared token", () => {
    expect(wolfToken({ CREDENTIALS_DIRECTORY: credDir("from-credential"), WORK_ENDPOINT: "http://local", WORK_TOKEN: "from-env" })).toEqual({
      token: "from-env",
      perWolf: false,
    });
  });

  it("without the pair, the per-wolf credential wins over WORK_TOKEN alone and is per-wolf", () => {
    expect(wolfToken({ CREDENTIALS_DIRECTORY: credDir("from-credential"), WORK_TOKEN: "from-env" })).toEqual({ token: "from-credential", perWolf: true });
    expect(wolfToken({ CREDENTIALS_DIRECTORY: credDir("from-credential"), WORK_ENDPOINT: "http://hub" })).toEqual({ token: "from-credential", perWolf: true });
  });

  it("reads the file named by WOLFPACK_TOKEN_FILE as a per-wolf token", () => {
    const d = credDir("from-file");
    expect(wolfToken({ WOLFPACK_TOKEN_FILE: join(d, "wolfpack-token"), WORK_TOKEN: "from-env" })).toEqual({ token: "from-file", perWolf: true });
  });

  it("falls back to WORK_TOKEN alone as shared, and is undefined with nothing", () => {
    expect(wolfToken({ CREDENTIALS_DIRECTORY: join(credDir("x"), "missing"), WORK_TOKEN: "from-env" })).toEqual({ token: "from-env", perWolf: false });
    expect(wolfToken({ WORK_TOKEN: "from-env" })).toEqual({ token: "from-env", perWolf: false });
    expect(wolfToken({})).toBeUndefined();
  });
});

describe("workHub", () => {
  async function headersOf(work: { perWolf?: boolean }): Promise<Record<string, string>> {
    let seen: Record<string, string> = {};
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_u: string, init: { headers: Record<string, string> }) => {
        seen = init.headers;
        return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
      }),
    );
    await workHub({ endpoint: "http://hub", token: "tok", ...work }, 1000, "alpha")!.work.list({ query: { workspace: "demo" } as never });
    return seen;
  }

  it("a per-wolf token sends Bearer and no X-Wolf or X-API-Key", async () => {
    const h = await headersOf({ perWolf: true });
    expect(h.Authorization).toBe("Bearer tok");
    expect(Object.keys(h).map((k) => k.toLowerCase())).not.toContain("x-wolf");
    expect(Object.keys(h).map((k) => k.toLowerCase())).not.toContain("x-api-key");
  });

  it("the shared token still names the wolf with X-Wolf", async () => {
    const h = await headersOf({});
    expect(h.Authorization).toBe("Bearer tok");
    expect(h["X-Wolf"]).toBe("alpha");
  });
});
