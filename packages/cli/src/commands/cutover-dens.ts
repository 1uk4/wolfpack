/**
 * `wolfpack cutover dens {snapshot,plan,apply,verify}` (F18 step 6): per wolf dir, a backup (tar of the whole wolf dir, sqlite
 * -wal/-shm included, sha256 manifest), then the focus-layout den migration (`wolfpack memory migrate`), then the wolf.yaml `models:`
 * block and the KB roots. Runs on the machine that owns the dens, never while the wolf runs. Built on hubd's cutover framework.
 *
 * Nothing is deleted: the migrator removes each old topic file once its copy is verified, so before it runs the old
 * `memory/topics` tree is copied to `<den>/.pre-cutover/memory/topics` (a dot-name is never read as a workspace place).
 * KB_BASE/KB_OPS: wolfd reads them from its process env only (nothing loads `<wolf>/.env`; workerd never opens it), and
 * `memory.live` is a deliberate owner step (fail-closed gate): both go to `<backup>/checklist.d/dens-<wolf>.md`.
 */
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import { loadWolfConfig } from "@wolfpack/engine";
import { cutover, type cutover as _c } from "@wolfpack/hubd";
import { parse, parseDocument } from "yaml";
import { CliError } from "../cli/errors.js";
import type { Flags } from "../cli/table.js";
import { formatPlan, socketAnswers } from "./memory-migrate.js";

type Step = _c.CutoverStep;
export interface DensOptions {
  verb: "snapshot" | "plan" | "apply" | "verify";
  wolfDirs: string[];
  backupDir: string;
  modelsFrom?: string;
  kbBase?: string;
  kbOps?: string;
  log?: (m: string) => void;
}

const yamlPath = (wolf: string) => join(wolf, "wolf.yaml");
const denOf = (wolf: string): string => loadWolfConfig(yamlPath(wolf)).config.den;

/** True when the den lies outside the wolf dir, so the wolf-dir tar does not contain it. */
function denOutside(wolf: string): boolean {
  const w = realpathSync(wolf);
  const d = realpathSync(denOf(wolf));
  return !(d === w || d.startsWith(w + sep));
}
const denBackupDir = (backupDir: string) => join(backupDir, "den-snapshot");

function listTree(dir: string, base = dir): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? listTree(join(dir, e.name), base) : [join(dir, e.name).slice(base.length + 1)])).sort();
}

export function findWolfDirs(dens: string[], root?: string): string[] {
  const out = dens.map((d) => resolve(d));
  if (root) for (const n of readdirSync(root).sort()) if (existsSync(join(root, n, "wolf.yaml"))) out.push(resolve(root, n));
  return [...new Set(out)];
}

async function assertStopped(wolf: string): Promise<void> {
  const socket = loadWolfConfig(yamlPath(wolf)).config.serve.socket;
  if (await socketAnswers(socket)) throw new Error(`wolf ${basename(wolf)} is running (wolfd answers on ${socket}); stop it first`);
}

function steps(o: DensOptions): Step[] {
  const mem = () => import("@wolfpack/memory");
  const migrate: Step = {
    name: "den-layout",
    check: async (c) => {
      const { planMigration, workspaceOfWorkId } = await mem();
      return { state: (await planMigration(denOf(c.hubData), { resolveWorkspace: workspaceOfWorkId })).alreadyMigrated ? "done" : "pending" };
    },
    plan: async (c) => {
      const { planMigration, workspaceOfWorkId } = await mem();
      return formatPlan(await planMigration(denOf(c.hubData), { resolveWorkspace: workspaceOfWorkId })).trimEnd().split("\n");
    },
    run: async (c) => {
      const { applyMigration, workspaceOfWorkId } = await mem();
      const old = join(denOf(c.hubData), "memory", "topics");
      const keep = join(denOf(c.hubData), ".pre-cutover", "memory", "topics");
      if (existsSync(old)) {
        const tmp = `${keep}.tmp`;
        const want = listTree(old);
        const have = () => (existsSync(keep) ? listTree(keep) : []);
        if (want.join("\n") !== have().join("\n")) {
          rmSync(tmp, { recursive: true, force: true });
          rmSync(keep, { recursive: true, force: true });
          mkdirSync(join(keep, ".."), { recursive: true });
          cpSync(old, tmp, { recursive: true });
          renameSync(tmp, keep);
        }
        if (want.join("\n") !== have().join("\n")) throw new Error(`kept copy ${keep} does not hold every topic file; not migrating`);
      }
      const r = await applyMigration(denOf(c.hubData), { resolveWorkspace: workspaceOfWorkId, isLive: () => Promise.resolve(false) });
      c.log(`  ${r.plan.topics.length} topic(s) filed, ${r.plan.poolLinesToStamp} pool line(s) stamped`);
    },
  };
  const modelsBlock = (): unknown => (o.modelsFrom ? (parse(readFileSync(o.modelsFrom, "utf8")) as { models?: unknown })?.models : undefined);
  const yamlStep: Step = {
    name: "wolf-yaml-models",
    check: (c) => ({ state: !o.modelsFrom || (parse(readFileSync(yamlPath(c.hubData), "utf8")) as { models?: unknown })?.models ? "done" : "pending" }),
    plan: () => ["add the models: block from --models-from to wolf.yaml (legacy keys stay)"],
    run: (c) => {
      const block = modelsBlock();
      if (!block) throw new Error("--models-from has no models: block");
      const doc = parseDocument(readFileSync(yamlPath(c.hubData), "utf8"));
      doc.set("models", block);
      const keepYaml = `${yamlPath(c.hubData)}.pre-cutover`;
      if (!existsSync(keepYaml)) copyFileSync(yamlPath(c.hubData), keepYaml);
      const tmp = `${yamlPath(c.hubData)}.tmp`;
      writeFileSync(tmp, String(doc));
      renameSync(tmp, yamlPath(c.hubData));
    },
  };
  const checklistFile = (wolf: string) => join(o.backupDir, "checklist.d", `dens-${basename(wolf)}.md`);
  const kbStep: Step = {
    name: "den-checklist",
    check: (c) => ({ state: existsSync(checklistFile(c.hubData)) ? "done" : "pending" }),
    plan: (c) => [`write ${checklistFile(c.hubData)} (memory.live, KB roots)`],
    run: (c) => {
      const name = basename(c.hubData);
      const env = [o.kbBase ? `KB_BASE=${o.kbBase}` : "", o.kbOps ? `KB_OPS=${o.kbOps}` : ""].filter(Boolean);
      mkdirSync(join(o.backupDir, "checklist.d"), { recursive: true });
      writeFileSync(checklistFile(c.hubData), [
        `- [ ] ${name}: after the first clean start of the new wolfd, set \`memory: { live: true }\` in wolf.yaml (durable memory is gated off without it).`,
        `- [ ] ${name}: set the KB roots in the wolfd service env (workerd or the launchd plist) or use hub-KB mode (WOLFPACK_HUB_KB=1); \`<wolf>/.env\` is not read${env.length ? `. Values from the cutover flags: ${env.join(", ")}` : ""}.`,
        `- [ ] ${name}: old topic files are kept in \`.pre-cutover/memory/topics\` until the old layout is retired.`,
      ].join("\n") + "\n");
    },
  };
  return [migrate, yamlStep, kbStep];
}

export async function densCutover(o: DensOptions): Promise<void> {
  const log = o.log ?? console.log;
  if (!o.wolfDirs.length) throw new Error("name at least one --den <wolf dir> or --wolves-root <dir>");
  for (const wolf of o.wolfDirs) {
    const name = basename(wolf);
    const backupDir = join(o.backupDir, name);
    log(`== ${name}`);
    if (o.verb === "verify") {
      const v = await cutover.verifySnapshot(backupDir);
      if (!v.ok) throw new Error(`backup of ${name} NOT verified: ${v.problems.join("; ")}`);
      log(`verify: backup intact (${v.manifest!.files.length} files)`);
      if (denOutside(wolf)) {
        const dv = await cutover.verifySnapshot(denBackupDir(backupDir));
        if (!dv.ok) throw new Error(`den backup of ${name} NOT verified: ${dv.problems.join("; ")}`);
        log(`verify: den backup intact (${dv.manifest!.files.length} files)`);
      }
      continue;
    }
    if (o.verb !== "plan") await assertStopped(wolf);
    if (o.verb === "snapshot") {
      const m = await cutover.snapshotHub({ hubData: wolf, backupDir });
      log(`snapshot: ${m.files.length} files, ${m.bytes} bytes`);
      if (denOutside(wolf)) {
        const dm = await cutover.snapshotHub({ hubData: denOf(wolf), backupDir: denBackupDir(backupDir) });
        log(`snapshot (den outside the wolf dir): ${dm.files.length} files, ${dm.bytes} bytes`);
      }
      continue;
    }
    if (o.verb === "apply") {
      const wv = await cutover.verifySnapshot(backupDir);
      if (!wv.ok) throw new Error(`apply needs a verified snapshot of ${name} first: ${wv.problems.join("; ")}`);
      if (denOutside(wolf)) {
        const dv = await cutover.verifySnapshot(denBackupDir(backupDir));
        if (!dv.ok) throw new Error(`den of ${name} is outside the wolf dir and not covered by a verified snapshot: ${dv.problems.join("; ")}`);
      }
    }
    await cutover.runCutover({ mode: o.verb, hubData: wolf, backupDir, steps: steps(o), ledgerFreshMs: 0, noPortCheck: true, log });
  }
}

export async function densVerb(verb: DensOptions["verb"], flags: Flags): Promise<void> {
  const str = (k: string) => (typeof flags[k] === "string" ? (flags[k] as string) : undefined);
  const list = (k: string) => (Array.isArray(flags[k]) ? (flags[k] as string[]) : str(k) ? [str(k)!] : []);
  const backupDir = str("backup-dir");
  if (!backupDir) throw new CliError("failed", "cutover dens needs --backup-dir");
  try {
    await densCutover({ verb, wolfDirs: findWolfDirs(list("den"), str("wolves-root")), backupDir: resolve(backupDir), modelsFrom: str("models-from"), kbBase: str("kb-base"), kbOps: str("kb-ops") });
  } catch (e) {
    throw new CliError("failed", e instanceof Error ? e.message : String(e));
  }
}
