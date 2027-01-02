/**
 * The process behind one agent slot: node runtime-preview-slot-run.mjs <home> <port> <next> <appDir> <idleMs>. Runs `next dev` as its
 * child in the same process group, and exits when the slot is no longer in slots.json (released, reaped) or has been idle past idleMs:
 * that is what stops an idle slot when nobody runs a command. Stopping signals the whole group (next and its workers), then SIGKILLs it.
 * PREVIEW_SLOT_TICK_MS (default 30 s) sets how often it checks. Node builtins only.
 */
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createDebugCollector } from "./runtime-preview-debug.mjs";
import { createSlotProxy } from "./runtime-preview-slot-proxy.mjs";

const [home, port, next, app, idle] = process.argv.slice(2);
const file = path.join(home, ".wolfpack", "preview", "slots.json");
const idleMs = Number(idle) || 20 * 60_000;
// PREVIEW_SLOT_STATIC=1: the UI is the static shell (`next dev static-shell` on a free internal port); this process fronts it on the slot port
// and sends /v1 and /healthz to the hub (WOLFPACK_HUB_URL, token WOLFPACK_HUB_TOKEN when set).
const staticMode = process.env.PREVIEW_SLOT_STATIC === "1";
const freePort = () =>
  new Promise((ok) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => ok(p));
    });
  });
const inner = staticMode ? await freePort() : Number(port);
const git = (...args) => {
  try {
    return execFileSync("git", args, { cwd: app, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
};
let debug;
try {
  const shape = await import(pathToFileURL(path.resolve(app, "../../packages/debug/dist/index.js")).href);
  const header = () => {
    const changed = git("status", "--porcelain");
    return { commit: git("rev-parse", "--short=12", "HEAD"), dirty: changed === null ? null : changed !== "" };
  };
  debug = createDebugCollector({ parse: shape.parseRecord, render: shape.renderReport, dir: path.join(home, ".wolfpack", "preview", "debug"), header });
} catch {}
const child = spawn(process.execPath, [next, "dev", ...(staticMode ? ["static-shell"] : []), "--hostname", "127.0.0.1", "--port", String(inner)], {
  cwd: app,
  stdio: "inherit",
  env: debug ? { ...process.env, NEXT_PUBLIC_PREVIEW_DEBUG: "1" } : process.env,
});
// The slot port answers only once next itself accepts connections: a next that dies at start must never look like a ready slot.
const waitInner = async () => {
  for (;;) {
    if (
      await new Promise((ok) => {
        const c = net.connect(inner, "127.0.0.1", () => {
          c.destroy();
          ok(true);
        });
        c.on("error", () => ok(false));
      })
    )
      return;
    await new Promise((r) => setTimeout(r, 200));
  }
};
if (staticMode) {
  await waitInner();
  createSlotProxy({
    ui: { host: "127.0.0.1", port: inner },
    hub: { url: process.env.WOLFPACK_HUB_URL || `http://127.0.0.1:${process.env.STACK_PORT || 7141}`, token: process.env.WOLFPACK_HUB_TOKEN },
    onRequest: () => touch(),
    debug,
  }).listen(Number(port), "127.0.0.1");
}
// Every HTTP request counts as use: the record's lastUsed is bumped (at most every 10 s), so a slot someone is looking at never idles out.
let touched = 0;
const touch = () => {
  const t = Date.now();
  if (t - touched < 10_000) return;
  touched = t;
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    const mine = (data.slots ?? []).find((s) => String(s.port) === port && s.pid === process.pid);
    if (!mine) return;
    mine.lastUsed = t;
    fs.writeFileSync(`${file}.${process.pid}.tmp`, JSON.stringify(data, null, 2));
    fs.renameSync(`${file}.${process.pid}.tmp`, file);
  } catch {}
};
let stopping = false;
const signalGroup = (sig) => {
  try {
    process.kill(-process.pid, sig); // our group: next, its workers, and this process
  } catch {}
};
const stop = () => {
  if (stopping) return;
  stopping = true;
  signalGroup("SIGTERM");
  setTimeout(() => signalGroup("SIGKILL"), 3000).unref();
};
child.on("exit", () => {
  signalGroup("SIGTERM"); // workers next left behind
  setTimeout(() => signalGroup("SIGKILL"), 1000).unref();
  setTimeout(() => process.exit(0), 1500).unref();
});
process.on("SIGTERM", stop);
setInterval(
  () => {
    try {
      const mine = (JSON.parse(fs.readFileSync(file, "utf8")).slots ?? []).find((s) => String(s.port) === port && s.pid === process.pid);
      if (mine && Date.now() - mine.lastUsed <= idleMs) return;
    } catch (e) {
      if (e.code !== "ENOENT") return; // unreadable now (mid-write): look again next time
      // the file (or the whole home) is gone: nobody can release or touch this slot any more
    }
    stop();
  },
  Number(process.env.PREVIEW_SLOT_TICK_MS) || 30_000,
);
