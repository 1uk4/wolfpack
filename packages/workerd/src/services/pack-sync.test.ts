import { createServer, type Server } from "node:http";
import { mkdtempSync, readFileSync, rmSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PackFileSchema } from "@wolfpack/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { createPackSync } from "./pack-sync.js";

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const c of cleanup.splice(0)) c();
});

const packAt = (revision: number) =>
  PackFileSchema.parse({
    version: 1,
    revision,
    pack: { id: "demo", name: "Demo pack", owner: "owner" },
    machines: { mac: { roles: ["worker"] } },
    wolves: { alpha: { machine: "mac" } },
  });

/** A hub stand-in that answers GET /v1/pack like hubd (ETag, 304 on a matching If-None-Match) and records the conditional headers it saw. */
async function hub() {
  const state = { revision: 1, seen: [] as Array<string | undefined>, bodies: 0 };
  const s: Server = createServer((req, res) => {
    const etag = `"e1.${state.revision}"`;
    const none = req.headers["if-none-match"];
    state.seen.push(none as string | undefined);
    res.setHeader("ETag", etag);
    if (none === etag) return void res.writeHead(304).end();
    state.bodies++;
    res
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ revision: state.revision, etag: etag.slice(1, -1), pack: packAt(state.revision) }));
  });
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
  cleanup.push(() => s.close());
  const port = (s.address() as { port: number }).port;
  return { state, url: `http://127.0.0.1:${port}`, close: () => new Promise<void>((r) => s.close(() => r())) };
}

describe("createPackSync", () => {
  it("skips an unchanged revision: a conditional request, a 304, no body and no cache write", async () => {
    const h = await hub();
    const dir = mkdtempSync(join(tmpdir(), "pack-sync-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const cacheFile = join(dir, "pack-cache.json");
    const sync = createPackSync({ hubUrl: h.url, token: "t", cacheFile });

    const first = await sync.sync();
    expect(first.status).toBe("changed");
    expect(first.pack?.revision).toBe(1);
    utimesSync(cacheFile, new Date(1_000_000), new Date(1_000_000)); // a fixed mtime: any later write moves it
    const before = readFileSync(cacheFile, "utf8");

    const second = await sync.sync();
    expect(second.status).toBe("unchanged");
    expect(second.etag).toBe('"e1.1"');
    expect(h.state.seen).toEqual([undefined, '"e1.1"']);
    expect(h.state.bodies).toBe(1);
    expect(statSync(cacheFile).mtimeMs).toBe(1_000_000);
    expect(readFileSync(cacheFile, "utf8")).toBe(before);

    h.state.revision = 2;
    const third = await sync.sync();
    expect(third.status).toBe("changed");
    expect(third.pack?.revision).toBe(2);
    expect(h.state.bodies).toBe(2);
  });

  it("serves the cached pack when the hub is down, and a restarted workerd still sends the cached ETag", async () => {
    const h = await hub();
    const dir = mkdtempSync(join(tmpdir(), "pack-sync-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const cacheFile = join(dir, "pack-cache.json");
    await createPackSync({ hubUrl: h.url, token: "t", cacheFile }).sync();
    await h.close();

    const logs: string[] = [];
    const down = await createPackSync({ hubUrl: h.url, token: "t", cacheFile, timeoutMs: 500, log: (l) => logs.push(l) }).sync();
    expect(down.status).toBe("offline");
    expect(down.pack?.wolves.alpha?.machine).toBe("mac");
    expect(logs).toHaveLength(1);

    const h2 = await hub();
    const restarted = createPackSync({ hubUrl: h2.url, token: "t", cacheFile });
    expect(restarted.cached()?.revision).toBe(1);
    expect((await restarted.sync()).status).toBe("unchanged");
    expect(h2.state.seen).toEqual(['"e1.1"']);
  });
});
