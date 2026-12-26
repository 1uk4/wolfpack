/**
 * `wolfpack runtime migrate`: a Mac that runs its stack from a source checkout joins the one bundle update path (docs/design/one-update-path.md, step 3).
 * Order: manifest, install through the updater's own install code, check the installed bundle has every part and its workerd boots under the node the
 * plist uses, runtime: bundle, plists (a `.bak` of each source plist first; env, ports, data dirs and labels untouched), retire auto-update, reload.
 * The reload runs in a detached one-shot job (`migrate-reload.mjs`): the CLI is usually a child of the very job it restarts, so it cannot do it itself.
 * The job re-bootstraps the `.bak` plists if the new ones fail to come up, and writes `<root>/update/migrate-result.json`. Every step reads its state
 * from disk, so a rerun after a partial migrate repairs it. The service-manager command and the network are injected.
 */
import { execFile } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { LAUNCHD_AUTO_UPDATE_LABEL, LAUNCHD_SERVICE_LABELS } from "./adapters.js";
import { fetchBundleEntry, type Fetch, type ManifestBundle } from "./bundle.js";
import { convertIfPlain, isVerified, safeVersion, switchTo, versionDir } from "./layout.js";
import { updateDir } from "./status.js";
import { installBundleEntry, type Channel } from "./updater.js";
import { readUpdaterSubscription } from "./wire.js";

export interface HelperLabel {
  label: string;
  plist: string;
  /** Put back (and bootstrap again) when the new plist does not come up. */
  restoreFrom: string | null;
  /** Wait for `state = running` after bootstrap. */
  verify: boolean;
}
export interface HelperConfig {
  ctl: string;
  dom: string;
  mode: "migrate" | "revert";
  labels: HelperLabel[];
  /** Agents to boot out and leave out (auto-update); a rollback puts `restoreFrom` back at `plist` and loads it. */
  retire: { label: string; plist: string; restoreFrom: string | null }[];
  subscriptionFile: string;
  pendingFile: string;
  resultFile: string;
  jobLabel: string;
  verifyMs: number;
  pollMs: number;
  /** Pause between the 3 bootstrap attempts (EIO while a job tears down). */
  retryMs: number;
}

export interface MigrateOptions {
  root: string;
  agentsDir: string;
  subscriptionFile: string;
  manifestUrl: (c: Channel) => string;
  /** Runs the launchd control tool with these args; returns the exit code. */
  ctl: (args: string[]) => Promise<number>;
  uid: number;
  dryRun?: boolean;
  revert?: boolean;
  fetch?: Fetch;
  digest?: (url: string) => Promise<string | undefined>;
  say?: (m: string) => void;
  /** Runs the installed bundle's workerd with --help under `node`; null = booted, else the error. Default: spawns it. */
  smoke?: (node: string, workerdJs: string) => Promise<string | null>;
  /** Starts the detached reload job. Default: `launchctl submit` of the written script through `ctl`. */
  launch?: (cfgFile: string, cfg: HelperConfig, script: string) => Promise<void>;
  /** The control tool's path as the job runs it (default launchctl). */
  ctlPath?: string;
  /** How long to wait for the result file (0 = do not wait). */
  waitMs?: number;
  verifyMs?: number;
  retryMs?: number;
}
export interface MigrateResult {
  changed: boolean;
  /** False when the CLI should exit non-zero. */
  ok: boolean;
  message: string;
}

/**
 * Entry points the source stack runs from `<checkout>/packages/{workerd,wolfd,hubd}/dist/bin/<name>.js`: the plist `stack.mjs` writes and the one
 * `wolfpack join` writes both use this shape. Anything else that points into the checkout is warned about, not guessed at.
 */
const SOURCE_BIN = /(\/[^<>]*?)\/packages\/(workerd|wolfd|hubd)\/dist\/bin\/\2\.js/g;
const BUNDLE_BIN: Record<string, string> = { workerd: "workerd.mjs", wolfd: "wolfd/wolfd.mjs", hubd: "hubd/hubd.mjs" };
const ENV_ENTRY: Record<string, string> = { WORKERD_WOLFD_ENTRY: "wolfd/wolfd.mjs", WORKERD_HUBD_ENTRY: "hubd/hubd.mjs", HUBD_STATIC_DIR: "console" };
/** What an installed bundle must contain before any plist is touched. */
const REQUIRED_PARTS = ["workerd.mjs", "wolfd/wolfd.mjs", "hubd/hubd.mjs", "console/index.html"];
const bak = (f: string): string => `${f}.bak`;
const plistOf = (o: MigrateOptions, label: string): string => path.join(o.agentsDir, `${label}.plist`);
const paths = (o: MigrateOptions) => {
  const dir = updateDir(o.root);
  return {
    dir,
    script: path.join(dir, "migrate-reload.mjs"),
    cfg: path.join(dir, "migrate-reload.json"),
    pending: path.join(dir, "migrate-pending"),
    result: path.join(dir, "migrate-result.json"),
    log: path.join(dir, "migrate-reload.log"),
  };
};

/**
 * The plist text with every source-checkout entry point (ProgramArguments, the known entry env vars, WorkingDirectory) moved into the bundle, plus a
 * warning for each other string that still points into the checkout. Pure; the rest is untouched.
 */
export function rewritePlist(text: string, root: string): { text: string; warnings: string[] } {
  const cur = path.join(root, "wolfpack");
  const checkouts = new Set<string>();
  let out = text.replace(SOURCE_BIN, (_m, dir: string, name: string) => (checkouts.add(dir), path.join(cur, BUNDLE_BIN[name]!)));
  out = out.replace(/(<key>WorkingDirectory<\/key>\s*<string>)([^<]*)(<\/string>)/, (_m, a: string, dir: string, c: string) => {
    if (!dir.startsWith(cur)) checkouts.add(dir);
    return `${a}${dir.startsWith(cur) ? dir : cur}${c}`;
  });
  for (const [k, rel] of Object.entries(ENV_ENTRY))
    out = out.replace(
      new RegExp(`(<key>${k}</key>\\s*<string>)([^<]*)(</string>)`),
      (_m, a: string, v: string, c: string) => `${a}${v.startsWith(cur) ? v : path.join(cur, rel)}${c}`,
    );
  const warnings: string[] = [];
  for (const m of out.matchAll(/(?:<key>([^<]*)<\/key>\s*)?<string>([^<]*)<\/string>/g)) {
    const v = m[2]!;
    for (const c of checkouts) if (v === c || v.startsWith(`${c}/`)) warnings.push(`${m[1] ?? "argument"} still points into the source checkout: ${v}`);
  }
  return { text: out, warnings };
}

/** Where the Mac's LaunchAgents live; STACK_PLIST_DIR overrides it exactly as packages/devtools/src/stack/stack.mjs does (devtools cannot import this). */
export const launchAgentsDir = (env: NodeJS.ProcessEnv, home: string): string => env.STACK_PLIST_DIR || path.join(home, "Library/LaunchAgents");

/** The node a plist runs: its first absolute `…/node` string. */
export function nodeOfPlist(text: string): string | undefined {
  return [...text.matchAll(/<string>(\/[^<]*\/node)<\/string>/g)][0]?.[1];
}

const pointsAtBundle = (text: string, root: string): boolean => text.includes(`${path.join(root, "wolfpack")}/`) && rewritePlist(text, root).text === text;

function writeSubscription(file: string, patch: Record<string, string>): void {
  let cur: Record<string, unknown> = {};
  try {
    cur = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch {
    /* new file */
  }
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify({ ...cur, ...patch }, null, 2)}\n`);
  renameSync(tmp, file);
}

/** The detached job: boots out and bootstraps each label, checks the exit codes and that it runs, puts the .bak back on failure, writes the result. */
export const RELOAD_SOURCE = String.raw`import fs from "node:fs";
import { execFile } from "node:child_process";
const cfg = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ctl = (args) => new Promise((res) => execFile(cfg.ctl, args, { timeout: 30000 }, (e, out, err) => res({ code: e ? (typeof e.code === "number" ? e.code : 1) : 0, out: String(out || ""), err: String(err || "") })));
const log = (m) => console.log(new Date().toISOString() + " " + m);
async function load(l, verify) {
  await ctl(["bootout", cfg.dom + "/" + l.label]); // not loaded is fine
  let b = await ctl(["bootstrap", cfg.dom, l.plist]);
  for (let i = 1; b.code !== 0 && i < 3; i++) {
    await sleep(cfg.retryMs);
    b = await ctl(["bootstrap", cfg.dom, l.plist]);
  }
  if (b.code !== 0) return "bootstrap exited " + b.code + ": " + b.err.trim().slice(0, 200);
  if (!verify) return null;
  const end = Date.now() + cfg.verifyMs;
  while (Date.now() < end) {
    const p = await ctl(["print", cfg.dom + "/" + l.label]);
    if (p.code === 0 && /state = running/.test(p.out)) return null;
    await sleep(cfg.pollMs);
  }
  return "not running " + cfg.verifyMs + " ms after bootstrap";
}
const results = [];
let rolledBack = false;
try {
  for (const r of cfg.retire) await ctl(["bootout", cfg.dom + "/" + r.label]);
  for (const l of cfg.labels) {
    const error = await load(l, l.verify);
    results.push(error === null ? { label: l.label, ok: true } : { label: l.label, ok: false, error });
    if (error !== null) log(l.label + ": " + error);
  }
  if (results.some((r) => !r.ok) && cfg.mode === "migrate") {
    // Put every source plist back and load it, so the machine is as it was. The pending marker stays: a rerun reloads everything.
    rolledBack = true;
    for (const l of cfg.labels) {
      if (!l.restoreFrom || !fs.existsSync(l.restoreFrom)) continue;
      fs.copyFileSync(l.restoreFrom, l.plist);
      const e2 = await load(l, true);
      const r = results.find((x) => x.label === l.label);
      r.restored = e2 === null;
      if (e2 !== null) r.restoreError = e2;
    }
    for (const a of cfg.retire) {
      if (!a.restoreFrom || !fs.existsSync(a.restoreFrom)) continue;
      fs.copyFileSync(a.restoreFrom, a.plist);
      const e3 = await load({ label: a.label, plist: a.plist }, false);
      results.push({ label: a.label, ok: e3 === null, ...(e3 === null ? { restored: true } : { error: e3, restoreError: e3 }) });
    }
    try {
      const s = JSON.parse(fs.readFileSync(cfg.subscriptionFile, "utf8"));
      fs.writeFileSync(cfg.subscriptionFile, JSON.stringify({ ...s, runtime: "source" }, null, 2) + "\n");
    } catch {}
  }
} catch (e) {
  results.push({ label: "(job)", ok: false, error: String((e && e.message) || e) });
}
const ok = results.every((r) => r.ok);
if (ok) { try { fs.rmSync(cfg.pendingFile, { force: true }); } catch {} }
const tmp = cfg.resultFile + ".tmp";
fs.writeFileSync(tmp, JSON.stringify({ ok, mode: cfg.mode, rolledBack, labels: results, at: new Date().toISOString() }, null, 2) + "\n");
fs.renameSync(tmp, cfg.resultFile);
await ctl(["remove", cfg.jobLabel]);
`;

const exec = (cmd: string, args: string[]): Promise<{ code: number; out: string }> =>
  new Promise((resolve) => execFile(cmd, args, { timeout: 30_000 }, (err, out, serr) => resolve({ code: err ? 1 : 0, out: `${out}${serr}`.slice(0, 300) })));
async function defaultSmoke(node: string, workerdJs: string): Promise<string | null> {
  const r = await exec(node, [workerdJs, "--help"]);
  return r.code === 0 && /usage: workerd/.test(r.out) ? null : `the bundle's workerd did not start under ${node}: ${r.out.trim().slice(0, 200)}`;
}

async function runHelper(
  o: MigrateOptions,
  cfgIn: Omit<HelperConfig, "ctl" | "dom" | "resultFile" | "pendingFile" | "subscriptionFile" | "jobLabel" | "verifyMs" | "pollMs" | "retryMs">,
): Promise<MigrateResult & { started: boolean }> {
  const p = paths(o);
  const cfg: HelperConfig = {
    ...cfgIn,
    ctl: o.ctlPath ?? "launchctl",
    dom: `gui/${o.uid}`,
    resultFile: p.result,
    pendingFile: p.pending,
    subscriptionFile: o.subscriptionFile,
    jobLabel: `com.wolfpack.migrate-reload.${Date.now()}`,
    verifyMs: o.verifyMs ?? 45_000,
    pollMs: 1_000,
    retryMs: o.retryMs ?? 1_500,
  };
  mkdirSync(p.dir, { recursive: true });
  writeFileSync(p.script, RELOAD_SOURCE, { mode: 0o600 });
  writeFileSync(p.cfg, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  rmSync(p.result, { force: true });
  const launch =
    o.launch ??
    (async (cfgFile: string, c: HelperConfig, script: string) => {
      const code = await o.ctl(["submit", "-l", c.jobLabel, "-o", p.log, "-e", p.log, "--", process.execPath, script, cfgFile]);
      if (code !== 0) throw new Error(`could not start the reload job (launchctl submit exited ${code})`);
    });
  await launch(p.cfg, cfg, p.script);
  const where = `result: ${p.result}, log: ${p.log}`;
  const until = Date.now() + (o.waitMs ?? 0);
  do {
    if (existsSync(p.result)) {
      const r = JSON.parse(readFileSync(p.result, "utf8")) as {
        ok: boolean;
        rolledBack?: boolean;
        labels: { label: string; ok: boolean; error?: string; restored?: boolean; restoreError?: string }[];
      };
      const bad = r.labels.filter((l) => !l.ok).map((l) => `${l.label}: ${l.error}`);
      const badRestore = r.labels.filter((l) => l.restoreError).map((l) => `${l.label}: ${l.restoreError}`);
      const rb = r.rolledBack
        ? badRestore.length
          ? `; the .bak plists were put back but these did not come up again: ${badRestore.join("; ")}`
          : "; the .bak plists were put back and verified"
        : "";
      return {
        started: true,
        changed: true,
        ok: r.ok,
        message: r.ok ? `reloaded ${r.labels.map((l) => l.label).join(", ")} (${where})` : `reload failed${rb}: ${bad.join("; ")} (${where})`,
      };
    }
    if (Date.now() < until) await new Promise((r) => setTimeout(r, 200));
  } while (Date.now() < until);
  return {
    started: true,
    changed: true,
    ok: false,
    message: `outcome unknown, read ${p.log} (${where}). If the job was killed mid-run, running \`wolfpack runtime migrate\` again or the next login repairs it`,
  };
}

export async function migrateRuntime(o: MigrateOptions): Promise<MigrateResult> {
  const say = o.say ?? (() => {});
  const p = paths(o);
  const all = [...LAUNCHD_SERVICE_LABELS, LAUNCHD_AUTO_UPDATE_LABEL];
  const known = LAUNCHD_SERVICE_LABELS.map((l) => plistOf(o, l));

  if (o.revert) {
    const withBak = all.filter((l) => existsSync(bak(plistOf(o, l))));
    // A service plist that points at the bundle but has no .bak cannot be put back by us.
    const missing = LAUNCHD_SERVICE_LABELS.filter((l) => {
      const f = plistOf(o, l);
      return !existsSync(bak(f)) && existsSync(f) && pointsAtBundle(readFileSync(f, "utf8"), o.root);
    });
    if (withBak.length === 0)
      return {
        changed: false,
        ok: false,
        message: `nothing to revert: no .bak files in ${o.agentsDir}${missing.length ? `; these labels run from the bundle and have no .bak: ${missing.join(", ")}` : ""}`,
      };
    const tail = missing.length ? `; no .bak for ${missing.join(", ")} (runtime stays bundle, restore those plists by hand)` : "; runtime: source";
    if (o.dryRun)
      return { changed: false, ok: missing.length === 0, message: `dry run: would restore ${withBak.join(", ")}${tail}. versions/ is left in place` };
    for (const l of withBak) {
      copyFileSync(bak(plistOf(o, l)), plistOf(o, l));
      rmSync(bak(plistOf(o, l)));
    }
    if (missing.length === 0) writeSubscription(o.subscriptionFile, { runtime: "source" });
    const r = await runHelper(o, {
      mode: "revert",
      retire: [],
      labels: withBak.map((l) => ({ label: l, plist: plistOf(o, l), restoreFrom: null, verify: l !== LAUNCHD_AUTO_UPDATE_LABEL })),
    });
    return {
      changed: true,
      ok: r.ok && missing.length === 0,
      message: `restored ${withBak.join(", ")}${tail}; ${r.message}. The installed versions/ stay in place (delete by hand if unwanted)`,
    };
  }

  if (!known.some((f) => existsSync(f)))
    return { changed: false, ok: false, message: `nothing to migrate: none of these stack plists exists:\n${known.map((f) => `  - ${f}`).join("\n")}` };
  const warnings: string[] = [];
  const existing = LAUNCHD_SERVICE_LABELS.filter((l) => existsSync(plistOf(o, l)));
  const todo = existing.flatMap((l) => {
    const f = plistOf(o, l);
    const before = readFileSync(f, "utf8");
    const r = rewritePlist(before, o.root);
    warnings.push(...r.warnings.map((w) => `${l}: ${w}`));
    return r.text === before ? [] : [{ label: l, file: f, after: r.text, before }];
  });
  const warn = warnings.length ? `\nwarnings (not rewritten, fix by hand):\n${warnings.map((w) => `  - ${w}`).join("\n")}` : "";
  const retire = existsSync(plistOf(o, LAUNCHD_AUTO_UPDATE_LABEL));
  const pending = existsSync(p.pending);
  let fileSaysBundle = false;
  try {
    fileSaysBundle = (JSON.parse(readFileSync(o.subscriptionFile, "utf8")) as { runtime?: unknown }).runtime === "bundle";
  } catch {
    /* no file */
  }
  if (todo.length === 0 && !retire && !pending && fileSaysBundle) return { changed: false, ok: true, message: "already migrated: nothing to do" };

  const sub = readUpdaterSubscription(o.subscriptionFile);
  let entry: ManifestBundle | undefined;
  try {
    const found = await fetchBundleEntry(o.manifestUrl(sub.channel), o.fetch ?? fetch);
    if (!found) throw new Error(`the ${sub.channel} manifest has no bundle, so there is nothing to install; try again after the release finishes`);
    entry = found;
    if (!safeVersion(entry.version)) throw new Error("the manifest names an unusable bundle version");
  } catch (e) {
    if (!o.dryRun) throw e;
    entry = undefined;
  }
  if (o.dryRun) {
    const installed = entry && isVerified(o.root, entry.version);
    const plan = [
      entry
        ? installed
          ? `bundle ${entry.version} (${sub.channel}) is already installed under ${o.root}`
          : `install bundle ${entry.version} (${sub.channel}) under ${o.root}`
        : `install the ${sub.channel} bundle under ${o.root} (the manifest offers no usable bundle just now)`,
      `check it has ${REQUIRED_PARTS.join(", ")} and that its workerd starts`,
      `set runtime: bundle in ${o.subscriptionFile}`,
      ...todo.map((t) => `rewrite ${t.file} (backup ${bak(t.file)})`),
      ...(retire ? [`retire ${LAUNCHD_AUTO_UPDATE_LABEL} (backup kept, plist removed)`] : []),
      `reload ${[...new Set([...todo.map((t) => t.label), ...(pending ? existing : [])])].join(", ") || "no agents"} in a detached job`,
    ];
    return { changed: false, ok: true, message: `dry run, nothing changed:\n${plan.map((x) => `  - ${x}`).join("\n")}${warn}` };
  }

  // Everything that can fail without side effects on the services comes first: a failure leaves the plists, the link and the channel file as they were.
  mkdirSync(o.root, { recursive: true });
  convertIfPlain(o.root, "initial");
  await installBundleEntry(o.root, entry!, { ...(o.fetch ? { fetch: o.fetch } : {}), ...(o.digest ? { digest: o.digest } : {}), log: say });
  const vdir = versionDir(o.root, entry!.version);
  const lacking = REQUIRED_PARTS.filter((f) => !existsSync(path.join(vdir, f)));
  if (lacking.length) throw new Error(`the installed bundle ${entry!.version} is missing ${lacking.join(", ")}; nothing was changed`);
  const node = nodeOfPlist(readFileSync(plistOf(o, existing[0]!), "utf8")) ?? process.execPath;
  const smokeErr = await (o.smoke ?? defaultSmoke)(node, path.join(vdir, "workerd.mjs"));
  if (smokeErr) throw new Error(`${smokeErr}; nothing was changed`);

  switchTo(o.root, entry!.version);
  writeSubscription(o.subscriptionFile, { runtime: "bundle" });
  mkdirSync(p.dir, { recursive: true });
  writeFileSync(p.pending, `${new Date().toISOString()}\n`);
  for (const t of todo) {
    if (!existsSync(bak(t.file))) copyFileSync(t.file, bak(t.file)); // keep the first .bak: a half-rewritten plist is not the original
    const tmp = `${t.file}.tmp-${process.pid}`;
    writeFileSync(tmp, t.after);
    renameSync(tmp, t.file);
  }
  if (retire) {
    const f = plistOf(o, LAUNCHD_AUTO_UPDATE_LABEL);
    if (!existsSync(bak(f))) copyFileSync(f, bak(f));
    rmSync(f);
  }
  const reloadLabels = existing.filter((l) => todo.some((t) => t.label === l) || (pending && pointsAtBundle(readFileSync(plistOf(o, l), "utf8"), o.root)));
  const r = await runHelper(o, {
    mode: "migrate",
    retire: retire
      ? [{ label: LAUNCHD_AUTO_UPDATE_LABEL, plist: plistOf(o, LAUNCHD_AUTO_UPDATE_LABEL), restoreFrom: bak(plistOf(o, LAUNCHD_AUTO_UPDATE_LABEL)) }]
      : [],
    labels: reloadLabels.map((l) => ({
      label: l,
      plist: plistOf(o, l),
      restoreFrom: existsSync(bak(plistOf(o, l))) ? bak(plistOf(o, l)) : null,
      verify: true,
    })),
  });
  return { changed: true, ok: r.ok, message: `bundle ${entry!.version} installed; ${todo.length} plist(s) rewritten; ${r.message}${warn}` };
}

export { manifestUrlFor } from "./wire.js";
export { installRoot } from "./adapters.js";
