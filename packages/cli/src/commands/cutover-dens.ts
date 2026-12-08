/**
 * `wolfpack cutover dens {snapshot,plan,apply,verify}` (F18 step 6): per wolf dir, a backup (tar of the whole wolf dir, sqlite
 * -wal/-shm included, sha256 manifest), then the focus-layout den migration (`wolfpack memory migrate`), then the wolf.yaml `models:`
 * block and the KB roots. Runs on the machine that owns the dens, never while the wolf runs. Built on hubd's cutover framework.
 *
 * KB roots are not a wolf.yaml key: wolfd reads KB_BASE and KB_OPS from the wolf's environment, so they go into `<wolf>/.env`
 * (only when missing). Legacy wolf.yaml keys are never removed.
 * The first-start memory tidy-up guard: this command never sets `memory.live`; without it the new wolfd does not write the live
 * roots, so it cannot rewrite old data. Set `memory.live: true` at switch time.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync, appendFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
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
      writeFileSync(yamlPath(c.hubData), String(doc));
    },
  };
  const wanted = (): string[] => [o.kbBase ? `KB_BASE=${o.kbBase}` : "", o.kbOps ? `KB_OPS=${o.kbOps}` : ""].filter(Boolean);
  const missing = (wolf: string) => {
    const f = join(wolf, ".env");
    const text = existsSync(f) ? readFileSync(f, "utf8") : "";
    return wanted().filter((l) => !new RegExp(`^${l.split("=")[0]}=`, "m").test(text));
  };
  const kbStep: Step = {
    name: "kb-roots",
    check: (c) => ({ state: missing(c.hubData).length ? "pending" : "done" }),
    plan: (c) => [`add ${missing(c.hubData).map((l) => l.split("=")[0]).join(", ")} to .env`],
    run: (c) => appendFileSync(join(c.hubData, ".env"), missing(c.hubData).join("\n") + "\n"),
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
      continue;
    }
    if (o.verb !== "plan") await assertStopped(wolf);
    if (o.verb === "snapshot") {
      const m = await cutover.snapshotHub({ hubData: wolf, backupDir });
      log(`snapshot: ${m.files.length} files, ${m.bytes} bytes`);
      continue;
    }
    await cutover.runCutover({ mode: o.verb, hubData: wolf, backupDir, steps: steps(o), ledgerFreshMs: 0, log });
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
