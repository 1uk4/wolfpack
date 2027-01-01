// A real SIGKILL between task_done's reply and the summary write: the next start makes the summary up, exactly once.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seedNote, shipHub, type Hub } from "./__fixtures__/ship-hub.js";

const root = join(import.meta.dirname, "../..");
let bundle: string;
let den: string;
let hub: Hub;
let server: Server;
let endpoint: string;
let children: ChildProcess[];
/** Called after a Record append of the feature is applied; true: never answer it. */
let onAppend: () => boolean;

beforeAll(() => {
  bundle = mkdtempSync(join(root, "node_modules/.ship-crash-"));
  execFileSync(join(root, "node_modules/.bin/esbuild"), [
    join(import.meta.dirname, "__fixtures__/ship-child.ts"),
    "--bundle",
    "--platform=node",
    "--format=esm",
    "--packages=external",
    "--log-level=error",
    `--outfile=${join(bundle, "child.mjs")}`,
  ]);
});
afterAll(() => rmSync(bundle, { recursive: true, force: true }));

beforeEach(async () => {
  den = mkdtempSync(join(tmpdir(), "shc-"));
  seedNote(den);
  hub = shipHub();
  children = [];
  onAppend = () => false;
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const r = hub.handle(req.method!, req.url!, raw ? JSON.parse(raw) : {});
      if (req.method === "POST" && req.url!.endsWith("work-w-F/record") && onAppend()) return;
      res.writeHead(r.status, { "content-type": "application/json" }).end(JSON.stringify(r.data));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  endpoint = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterEach(() => {
  for (const c of children) c.kill("SIGKILL");
  server.closeAllConnections();
  server.close();
  rmSync(den, { recursive: true, force: true });
});

function run(mode: "ship" | "start", dieAt = "") {
  const child = spawn(process.execPath, [join(bundle, "child.mjs"), den, mode, dieAt], {
    env: { PATH: process.env.PATH, HOME: den, WORK_ENDPOINT: endpoint, WORK_TOKEN: "t", WOLF_DEN: den },
    stdio: ["ignore", "ignore", "inherit"],
  });
  children.push(child);
  return child;
}
const killed = (child: ChildProcess) => new Promise((r) => child.once("exit", (_code, signal) => r(signal)));

describe("ship notes after a kill", () => {
  it.each([
    ["right after the reply", "reply"],
    ["during the model call", "model"],
    ["after an append, before the marker", "append"],
  ])("killed %s: the next start writes the summary once", async (_name, dieAt) => {
    const first = run("ship", dieAt);
    if (dieAt === "append") onAppend = () => first.kill("SIGKILL");
    expect(await killed(first)).toBe("SIGKILL");
    onAppend = () => false;
    run("start");
    await vi.waitFor(() => expect(hub.summaries("work-w-T")).toBe(1), { timeout: 10_000 });
    const body = String(hub.items.get("work-w-F")!.body);
    expect(body.match(/<!-- src:distilled:work-w-T:decision:/g)).toHaveLength(1);
    expect(body.split("### Decisions")).toHaveLength(2);
    expect(hub.notes("work-w-T")).toBe(1);
  });
});
