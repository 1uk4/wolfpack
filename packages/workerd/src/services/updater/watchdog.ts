/**
 * The update watchdog: a small standalone node script that runs OUTSIDE workerd (a transient systemd --user unit, or a one-shot launchd job; see
 * ServiceAdapter.launchOutside), so the restart it performs cannot kill it. It restarts the units, then judges the new version with the same
 * criteria as deploy/release/deploy-release.sh: the unit is active; after a settle period the unit's identity (systemd InvocationID + NRestarts,
 * launchd pid + runs) is unchanged, so a crash loop fails; and workerd's local /healthz answers with the new bundle version within the health timeout.
 * Pass: status healthy, prune. Fail: switch the symlink back, restart, check the old version the same way; rolled-back, or failed with code
 * `rollback-unhealthy` (deploy-release.sh exit 4). It heartbeats status.json (updatedAt) so `resume()` can tell a dead watchdog from a live one,
 * and it owns `<root>/update/lock` until it is done.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Cmd, ServiceAdapter } from "./adapters.js";
import { updateDir } from "./status.js";

export interface WatchdogConfig {
  root: string;
  /** The version just switched to (must answer /healthz as `bundle`). */
  to: string;
  /** The version to go back to, or null (nothing to roll back to). */
  from: string | null;
  units: string[];
  restart: Cmd[];
  probe: ServiceAdapter["probe"];
  /**
   * Extra health checks for a root host, run after the bundle check and part of the same settle: `http` URLs must answer 200 (and contain `contains`
   * when given: the console index), `sockets` must exist (a wolfd's serve socket). Nothing here is executed.
   */
  extra?: { http?: { host: string; port: number; path: string; contains?: string }[]; sockets?: string[] };
  /** Overrides the probe binaries (tests). */
  ctl?: { journalctl?: string; systemctl?: string; launchctl?: string };
  host: string;
  port: number;
  settleMs: number;
  healthTimeoutMs: number;
  pollMs: number;
  /** Version dir names kept by the prune after a pass. */
  keep: string[];
  /** launchd one-shot job label to remove when done. */
  jobLabel?: string;
  /** Names this launch (the transient unit / job label); status.json carries the same value, so a job that launchd runs again later finds it is stale. */
  job?: string;
}

export const WATCHDOG_SOURCE = String.raw`import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { execFile } from "node:child_process";
const cfg = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const upd = path.join(cfg.root, "update");
const statusFile = path.join(upd, "status.json");
const lockFile = path.join(upd, "lock");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readStatus = () => { try { return JSON.parse(fs.readFileSync(statusFile, "utf8")); } catch { return {}; } };
function setStatus(p) {
  const n = { ...readStatus(), ...p, updatedAt: new Date().toISOString() };
  const tmp = statusFile + "." + process.pid + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(n, null, 2) + "\n");
  fs.renameSync(tmp, statusFile);
}
const run = (cmd, args) => new Promise((res) => execFile(cmd, args, { timeout: 30000 }, (e, out, err) => res({ code: e ? (typeof e.code === "number" ? e.code : 1) : 0, out: String(out || ""), err: String(err || "") })));
// A launchd job can be run again by launchd (login, kickstart): only act while the status still says THIS launch is restarting.
const st0 = readStatus();
if (st0.state !== "restarting" || st0.to !== cfg.to || (st0.job || null) !== (cfg.job || null)) {
  if (cfg.jobLabel) await run("launchctl", ["remove", cfg.jobLabel]);
  process.exit(0);
}
const beat = setInterval(() => { try { setStatus({}); } catch {} }, 5000);
function get(host, port, p, parse, contains) {
  return new Promise((res) => {
    const req = http.get({ host, port, path: p, timeout: 3000 }, (r) => {
      let b = "";
      r.on("data", (c) => (b += c));
      r.on("end", () => { try { res(r.statusCode === 200 && (!contains || b.includes(contains)) ? (parse ? JSON.parse(b) : true) : null); } catch { res(null); } });
    });
    req.on("error", () => res(null));
    req.on("timeout", () => { req.destroy(); res(null); });
  });
}
function health() { return get(cfg.host, cfg.port, "/healthz", true); }
async function extraOk() {
  const x = cfg.extra || {};
  for (const h of x.http || []) if (!(await get(h.host, h.port, h.path, false, h.contains))) return false;
  for (const p of x.sockets || []) if (!fs.existsSync(p)) return false;
  return true;
}
// Root hosts: no error-priority journal line for any unit's CURRENT invocation (the deploy-release.sh check). Skipped for the other probes.
async function journalOk(invs) {
  if (cfg.probe.kind !== "systemd-system") return true;
  for (const v of invs) {
    if (!v.iid) continue;
    const r = await run((cfg.ctl && cfg.ctl.journalctl) || "journalctl", ["-p", "err", "-q", "--no-pager", "_SYSTEMD_INVOCATION_ID=" + v.iid]);
    if (r.code !== 0 || r.out.trim()) return false; // fail closed: a journalctl that is missing or errors cannot clear the version
  }
  return true;
}
async function snap() {
  const ids = [];
  const invs = [];
  let active = cfg.units.length > 0;
  for (const u of cfg.units) {
    if (cfg.probe.kind === "systemd-user" || cfg.probe.kind === "systemd-system") {
      const r = await run((cfg.ctl && cfg.ctl.systemctl) || "systemctl", [...(cfg.probe.kind === "systemd-user" ? ["--user"] : []), "show", u, "-p", "ActiveState", "-p", "InvocationID", "-p", "NRestarts"]);
      const kv = Object.fromEntries(r.out.split("\n").filter(Boolean).map((l) => { const i = l.indexOf("="); return [l.slice(0, i), l.slice(i + 1)]; }));
      if (kv.ActiveState !== "active") active = false;
      ids.push(u + ":" + kv.InvocationID + ":" + kv.NRestarts);
      invs.push({ u, iid: kv.InvocationID });
    } else {
      const r = await run((cfg.ctl && cfg.ctl.launchctl) || "launchctl", ["print", cfg.probe.dom + "/" + u]);
      if (r.code !== 0) continue; // not loaded on this machine
      loadedAny = true;
      if (!/state = running/.test(r.out)) active = false;
      ids.push(u + ":" + ((/\bpid = (\d+)/.exec(r.out) || [])[1]) + ":" + ((/\bruns = (\d+)/.exec(r.out) || [])[1]));
    }
  }
  if (cfg.probe.kind === "launchd" && !loadedAny) active = false;
  return { active, id: ids.join("|"), invs };
}
let loadedAny = false;
// The rollback leg is lenient about a MISSING bundle field: an older version's /healthz does not report one. The new version must always report it.
const wantBundle = (h, v, lenient) => !!h && (h.bundle === v || (lenient && h.bundle === undefined));
async function waitHealthy(version, lenient) {
  const deadline = Date.now() + cfg.healthTimeoutMs;
  while (Date.now() < deadline) {
    loadedAny = false;
    const s = await snap();
    const h = await health();
    if (s.active && wantBundle(h, version, lenient) && (await extraOk())) {
      await sleep(cfg.settleMs);
      loadedAny = false;
      const s2 = await snap();
      const h2 = await health();
      if (s2.active && s2.id === s.id && wantBundle(h2, version, lenient) && (await extraOk()) && (await journalOk(s2.invs))) return true;
    }
    await sleep(cfg.pollMs);
  }
  return false;
}
async function restart() {
  let bad = 0;
  for (const c of cfg.restart) { const r = await run(c.cmd, c.args); if (r.code !== 0) bad++; }
  return bad;
}
function link(target, l) {
  const tmp = l + "." + process.pid + ".wd";
  try { fs.rmSync(tmp, { force: true }); } catch {}
  fs.symlinkSync(target, tmp);
  fs.renameSync(tmp, l);
}
function prune() {
  const vdir = path.join(cfg.root, "versions");
  for (const n of fs.readdirSync(vdir)) {
    const p = path.join(vdir, n);
    if (n.startsWith(".stage-") || (!n.startsWith(".") && !cfg.keep.includes(n))) fs.rmSync(p, { recursive: true, force: true });
  }
}
async function main() {
  fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, at: Date.now(), token: "watchdog" }));
  setStatus({ state: "restarting", step: "restarting services" });
  await restart();
  setStatus({ state: "checking-health", step: "checking the new version" });
  if (await waitHealthy(cfg.to, false)) {
    setStatus({ state: "healthy", step: null, error: null, errorCode: null });
    try { prune(); } catch {}
    return;
  }
  if (!cfg.from) { setStatus({ state: "failed", step: null, errorCode: "unhealthy", error: "the new version did not come up healthy and there is no previous version to go back to" }); return; }
  setStatus({ step: "the new version is not healthy; going back" });
  link(path.join("versions", cfg.from), path.join(cfg.root, "wolfpack"));
  link(path.join("versions", cfg.to), path.join(cfg.root, "previous"));
  await restart();
  setStatus({ state: "checking-health", step: "checking the previous version" });
  if (await waitHealthy(cfg.from, true)) setStatus({ state: "rolled-back", rolledBack: true, step: null, errorCode: "unhealthy", error: "the new version did not come up healthy; went back to " + cfg.from });
  else setStatus({ state: "failed", rolledBack: true, step: null, errorCode: "rollback-unhealthy", error: "the new version was unhealthy and so is the previous one; manual recovery is needed" });
}
let code = 0;
try { await main(); } catch (e) { code = 1; try { setStatus({ state: "failed", step: null, errorCode: "watchdog", error: "the update watchdog crashed: " + String(e && e.message || e).slice(0, 200) + " (log: " + path.join(upd, "watchdog.log") + " or journalctl --user)" }); } catch {} }
clearInterval(beat);
try { const l = JSON.parse(fs.readFileSync(lockFile, "utf8")); if (l.pid === process.pid) fs.rmSync(lockFile, { force: true }); } catch {}
if (cfg.jobLabel) await run("launchctl", ["remove", cfg.jobLabel]);
process.exit(code);
`;

/** Writes the script and its config into `<root>/update/` and returns the argv that runs it with `node`. */
export function writeWatchdog(cfg: WatchdogConfig, tag: string, node: string = process.execPath): string[] {
  const dir = updateDir(cfg.root);
  mkdirSync(dir, { recursive: true, mode: 0o755 });
  const script = path.join(dir, "watchdog.mjs");
  const conf = path.join(dir, `watchdog-${tag}.json`);
  writeFileSync(script, WATCHDOG_SOURCE, { mode: 0o600 });
  writeFileSync(conf, JSON.stringify(cfg), { mode: 0o600 });
  return [node, script, conf];
}
