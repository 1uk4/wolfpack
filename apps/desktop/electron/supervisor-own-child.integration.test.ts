/**
 * Seam: the app supervisor (electron/supervisor.cjs) with tiny stand-in hubd and workerd bundles. Catches: another server on
 * a picked port being taken for the child the app spawned. Misses: the real bundles' output (supervisor.integration.test.ts).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const { createSupervisor } = createRequire(import.meta.url)("./supervisor.cjs");

const serve = (name: string, line: string) => `
import { createServer } from "node:http";
const args = process.argv.slice(2);
if (args[0] === "pair") { console.log("pairing code: fake-code"); process.exit(0); }
if (args[0] === "tokens") process.exit(0);
const port = Number(args[args.indexOf("--port") + 1]);
const server = createServer((req, res) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(req.url === "/v1/pair" ? { token: "t-${name}", hostId: "h" } : { wolves: [{ status: "online" }] }));
});
server.on("error", (e) => { console.error(e.message); process.exit(1); });
server.listen(port, "127.0.0.1", () => console.log(\`${line}\`));
`;

let root: string;
const squatters: Server[] = [];
const sups: { stop(): Promise<void> }[] = [];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "app-own-"));
  const ext = join(root, "runtime", "extensions", "wolfpack-memory");
  mkdirSync(ext, { recursive: true });
  writeFileSync(join(ext, "index.js"), "");
  writeFileSync(join(root, "runtime", "hubd.mjs"), serve("hubd", "hubd listening on http://127.0.0.1:${port} (data dir x)"));
  writeFileSync(join(root, "runtime", "workerd.mjs"), serve("workerd", "workerd: serving http://127.0.0.1:${port} (1 wolves)"));
});
afterEach(async () => {
  await Promise.all(sups.splice(0).map((s) => s.stop()));
  for (const s of squatters.splice(0)) s.close(() => undefined).closeAllConnections();
  rmSync(root, { recursive: true, force: true });
});

/** Some other server: healthy on /healthz, `status` everywhere else. `seen` is everything asked of it beyond /healthz. */
async function squat(status: number, port = 0) {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    if (req.url !== "/healthz") seen.push(`${req.method} ${req.url}`);
    res.writeHead(req.url === "/healthz" ? 200 : status).end("{}");
  });
  squatters.push(server);
  await new Promise<void>((r) => server.listen(port, "127.0.0.1", () => r()));
  return { port: (server.address() as { port: number }).port, seen };
}

function make(extra: object = {}) {
  const s = createSupervisor({
    stateDir: join(root, "state"),
    wolvesDir: join(root, "Wolves"),
    runtimeDir: join(root, "runtime"),
    nodeBin: process.execPath,
    apiKey: "sk-test-fake-key",
    ...extra,
  });
  sups.push(s);
  return s;
}

describe("the app talks only to the servers it started", () => {
  it.each([
    ["hubd", "a server with no pairing route (404)", 1, 404],
    ["hubd", "another hubd (401)", 1, 401],
    ["workerd", "another server", 2, 404],
  ] as const)("start moves %s to another port when its picked port is held by %s", async (name, _what, pick, status) => {
    const other = await squat(status);
    let calls = 0;
    const s = make({ pickPort: async (free: () => Promise<number>) => (++calls === pick ? other.port : free()) });
    await s.start();
    expect(s.ports[name]).not.toBe(other.port);
    expect(other.seen).toEqual([]);
  });

  it("restarting hubd fails with the taken port as its reason when another server holds it", async () => {
    let other: Promise<{ seen: string[] }> | undefined;
    let armed = false;
    const s = make({
      log: (l: string) => {
        if (armed && !other && l.startsWith("hubd exited")) other = squat(404, s.ports.hubd);
      },
    });
    await s.start();
    armed = true;
    await expect(s.restart("hubd")).rejects.toThrow(/EADDRINUSE/);
    expect((await other!).seen).toEqual([]);
  });
});
