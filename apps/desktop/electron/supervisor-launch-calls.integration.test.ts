import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { createSupervisor } = createRequire(import.meta.url)("./supervisor.cjs");

// Files in `root` switch the stand-in: fail-<command or label> exits 1 (fail-once-<label> only once), hang-<command or label> does not answer.
const hubd = (root: string) => `
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
const root = ${JSON.stringify(root)};
const args = process.argv.slice(2);
const val = (f) => args[args.indexOf(f) + 1];
const is = (p) => [args[0], val("--label")].some((n) => existsSync(root + "/" + p + "-" + n));
appendFileSync(root + "/pids.log", process.pid + "\\n");
if (args[0] !== "serve") {
  appendFileSync(root + "/calls.log", [args[0], args.includes("--label") ? val("--label") : "", process.pid].join(":") + "\\n");
  const once = root + "/fail-once-" + val("--label");
  if (is("fail") || existsSync(once)) { rmSync(once, { force: true }); console.error("boom"); process.exit(1); }
  if (args[0] === "tokens") {
    const store = val("--data-dir") + "/auth/tokens.json";
    const hash = createHash("sha256").update(JSON.parse(readFileSync(val("--token-file"), "utf8")).token).digest("hex");
    const s = JSON.parse(readFileSync(store, "utf8"));
    for (const t of s.tokens) if (t.hash === hash) t.isOwner = true;
    writeFileSync(store, JSON.stringify(s));
    process.exit(0);
  }
  if (is("hang")) { appendFileSync(root + "/hung.log", process.pid + "\\n"); setTimeout(() => process.exit(1), 120000); }
  else { console.log("pairing code: code-" + process.pid); process.exit(0); }
} else {
  const port = Number(val("--port"));
  createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ token: "t", hostId: "h" }));
  }).listen(port, "127.0.0.1", () => console.log("hubd listening on http://127.0.0.1:" + port + " (x)"));
}
`;
const workerd = (root: string) => `
import { appendFileSync } from "node:fs";
import { createServer } from "node:http";
appendFileSync(${JSON.stringify(root)} + "/pids.log", process.pid + "\\n");
const args = process.argv.slice(2);
const port = Number(args[args.indexOf("--port") + 1]);
createServer((req, res) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ wolves: [{ status: "online" }] }));
}).listen(port, "127.0.0.1", () => console.log("workerd: serving http://127.0.0.1:" + port + " (1 wolves)"));
`;

let root: string;
const sups: { stop(): Promise<void> }[] = [];
const logs: string[] = [];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "app-calls-"));
  logs.length = 0;
  const ext = join(root, "runtime", "extensions", "wolfpack-memory");
  mkdirSync(ext, { recursive: true });
  writeFileSync(join(ext, "index.js"), "");
  writeFileSync(join(root, "runtime", "hubd.mjs"), hubd(root));
  writeFileSync(join(root, "runtime", "workerd.mjs"), workerd(root));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(sups.splice(0).map((s) => s.stop(200)));
  for (const pid of pids("pids.log").filter(alive)) process.kill(pid, "SIGKILL");
  rmSync(root, { recursive: true, force: true });
});

const lines = (file: string) => (existsSync(join(root, file)) ? readFileSync(join(root, file), "utf8").split("\n").filter(Boolean) : []);
const pids = (file: string) => lines(file).map(Number);
const alive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
const windowCodes = () => lines("calls.log").flatMap((l) => (l.startsWith("pair:app window:") ? [`code-${l.split(":")[2]}`] : []));
const until = (ready: () => boolean) => vi.waitFor(() => expect(ready()).toBe(true), { timeout: 20_000 });

function make() {
  const s = createSupervisor({
    stateDir: join(root, "state"),
    wolvesDir: join(root, "Wolves"),
    runtimeDir: join(root, "runtime"),
    nodeBin: process.execPath,
    log: (l: string) => logs.push(l),
  });
  sups.push(s);
  return s;
}

const storeFile = () => join(root, "state", "hub", "auth", "tokens.json");
function seed(owner: boolean, suffix = "") {
  mkdirSync(join(root, "state", "hub", "auth"), { recursive: true });
  const tokens = ["hub-token.json", "console-hub-token.json"].map((file) => {
    const token = file + suffix;
    writeFileSync(join(root, "state", file), JSON.stringify({ token }));
    return { hash: createHash("sha256").update(token).digest("hex"), ...(owner ? { isOwner: true } : {}) };
  });
  const phone = { hash: "a-phone", isOwner: true };
  writeFileSync(storeFile(), JSON.stringify({ tokens: [...tokens, phone] }));
}
const owners = () => JSON.parse(readFileSync(storeFile(), "utf8")).tokens.map((t: { isOwner?: boolean }) => t.isOwner === true);
const promotions = () => lines("calls.log").filter((c) => c.startsWith("tokens:"));
async function launch() {
  const s = make();
  await s.start();
  await s.stop();
}

describe("launch calls to the hubd command line", () => {
  it("promotes the app's tokens only while the hub does not have them as owner devices", async () => {
    seed(true);
    await launch();
    expect(promotions()).toHaveLength(0);
    seed(false); // restored data, or minted without --owner
    await launch();
    expect(owners()).toEqual([true, true, true]);
    seed(false, "-changed");
    await launch();
    expect(owners()).toEqual([true, true, true]);
  });

  it("promotes when the token store is unreadable, logs a failure and tries again on the next launch", async () => {
    seed(false);
    writeFileSync(join(root, "fail-tokens"), "");
    await launch();
    expect(logs).toContain("could not make the app's wolf hub token an owner device: boom");
    rmSync(join(root, "fail-tokens"));
    await launch();
    expect(owners()).toEqual([true, true, true]);
    const before = promotions().length;
    writeFileSync(storeFile(), "{ half a fi");
    await launch().catch(() => {});
    expect(promotions().length).toBeGreaterThan(before);
  });

  it("gives a new window code on each ask, and reports a failing call as before", async () => {
    const s = make();
    await s.start();
    const first = await s.mintWindowCode();
    const second = await s.mintWindowCode();
    expect(first).toMatch(/^code-\d+$/);
    expect(second).not.toBe(first);
    writeFileSync(join(root, "fail-pair"), "");
    await expect(s.mintWindowCode()).rejects.toThrow("could not mint a pairing code for the window: boom");
  });

  it("hands out the code minted during the start, without another call", async () => {
    const s = make();
    await s.start();
    await until(() => windowCodes().length === 1);
    const [early] = windowCodes();
    expect(await s.mintWindowCode()).toBe(early);
    expect(windowCodes()).toHaveLength(1);
  });

  it("does not hand out an early code older than 5 minutes", async () => {
    const s = make();
    await s.start();
    await until(() => windowCodes().length === 1);
    const [early] = windowCodes();
    const later = Date.now() + 5 * 60_000 + 1;
    vi.spyOn(Date, "now").mockReturnValue(later);
    expect(await s.mintWindowCode()).not.toBe(early);
  });

  it("asks again when the early mint failed", async () => {
    writeFileSync(join(root, "fail-once-app window"), "");
    const s = make();
    await s.start();
    expect(await s.mintWindowCode()).toMatch(/^code-\d+$/);
    expect(windowCodes()).toHaveLength(2);
  });

  it("a quit while calls are still running ends the start and leaves no process behind", async () => {
    writeFileSync(join(root, "hang-pair"), "");
    const s = make();
    const started = s.start().catch((e: Error) => e);
    await until(() => pids("hung.log").length === 2);
    await s.stop(200);
    await until(() => !pids("pids.log").some(alive));
    expect(await started).toMatchObject({ stopped: true });
  });

  it("a system shutdown does not signal a running call, which could hold the token lock", async () => {
    writeFileSync(join(root, "hang-pair"), "");
    const s = make();
    const started = s.start().catch((e: Error) => e);
    await until(() => pids("hung.log").length === 2);
    s.killAllSync();
    await new Promise((r) => setTimeout(r, 200));
    expect(pids("hung.log").map(alive)).toEqual([true, true]);
    await s.stop(200);
    expect(await started).toMatchObject({ stopped: true });
  });

  it("a quit while the work token is being minted does not report work items as broken", async () => {
    writeFileSync(join(root, "hang-wolf-work"), "");
    const s = make();
    const started = s.start().catch((e: Error) => e);
    await until(() => pids("hung.log").length === 1);
    await s.stop(200);
    await started;
    expect(logs.filter((l) => l.includes("work items are not set up"))).toEqual([]);
  });
});
