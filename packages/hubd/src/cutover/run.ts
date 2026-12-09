import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { outboxPreflight } from "./preflight.js";
import { probeLive } from "./probe.js";
import { ledgerStat, verifySnapshot } from "./snapshot.js";
import { STEPS } from "./steps/index.js";
import type { CutoverContext, CutoverOptions, CutoverStep } from "./types.js";

export const STATE_NAME = "cutover-state.json";

export interface RunOptions {
  mode: "plan" | "apply";
  hubData: string;
  backupDir: string;
  hubHost?: string;
  hubPort?: number;
  /** Explicit opt-out of the live-listener probe; without it plan/apply need hubPort. */
  noPortCheck?: boolean;
  ledgerFreshMs?: number;
  /** Visible workerd data dirs whose outbox must be empty before apply. */
  workerdData?: string[];
  oldConsoleData?: string;
  steps?: CutoverStep[];
  log?: (line: string) => void;
  options?: CutoverOptions;
}

interface State {
  steps: Record<string, { doneAt: string }>;
  /** The ledger mtime cutover itself left behind: a rerun must not read it as a live hub. */
  ledgerMtimeMs?: number;
}

const readState = (backupDir: string): State => {
  const f = join(backupDir, STATE_NAME);
  return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as State) : { steps: {} };
};

/** plan = apply --dry-run: reads and prints, writes nothing. apply: preflight (verified backup, quiet source), then each step in order. */
export async function runCutover(o: RunOptions): Promise<void> {
  const log = o.log ?? console.log;
  const steps = o.steps ?? STEPS;
  const ctx: CutoverContext = { hubData: o.hubData, backupDir: o.backupDir, log, oldConsoleData: o.oldConsoleData, ...(o.options ? { options: o.options } : {}) };
  const apply = o.mode === "apply";
  if (!o.hubPort && !o.noPortCheck) throw new Error("cutover needs --hub-port <n> (the port the old hub listened on) so a running hub is caught; pass --no-port-check only if it has no listener");

  const v = await verifySnapshot(o.backupDir);
  const live = await probeLive({ hubData: o.hubData, hubHost: o.hubHost, hubPort: o.hubPort, ledgerFreshMs: o.ledgerFreshMs, ledgerAcceptedMtimeMs: readState(o.backupDir).ledgerMtimeMs });
  if (apply) {
    if (!v.ok) throw new Error(`no verified backup in ${o.backupDir}: ${v.problems.join("; ")}`);
    if (live.length) throw new Error(`the source hub looks live: ${live.join("; ")}. Stop it first.`);
    const prior = readState(o.backupDir);
    const led = v.manifest?.ledger;
    if (Object.keys(prior.steps).length === 0 && v.manifest && "ledger" in v.manifest) {
      const now = ledgerStat(o.hubData);
      if (JSON.stringify(now) !== JSON.stringify(led ?? null)) throw new Error("hub data changed since the snapshot; take a new snapshot");
    }
  } else {
    if (!v.ok) log(`warning: no verified backup (${v.problems.join("; ")}); apply would refuse`);
    for (const l of live) log(`warning: source looks live: ${l}; apply would refuse`);
  }
  const ob = outboxPreflight(o.workerdData ?? []);
  if (apply && ob.refusals.length) throw new Error(`machine outbox not drained: ${ob.refusals.join("; ")}`);
  for (const r of ob.refusals) log(`warning: ${r}; apply would refuse`);
  if (apply) {
    mkdirSync(join(o.backupDir, "checklist.d"), { recursive: true });
    writeFileSync(join(o.backupDir, "checklist.d", "00-outbox.md"), ob.checklist);
  }
  log(`preflight: backup ${v.ok ? "verified" : "NOT verified"}, source ${live.length ? "live" : "quiet"}`);

  for (const step of steps) {
    const c = await step.check(ctx);
    if (c.state === "done") {
      log(`${step.name}: skipped (already applied)${c.detail ? ` - ${c.detail}` : ""}`);
      continue;
    }
    if (!apply) {
      for (const l of await step.plan(ctx)) log(`${step.name}: would ${l}`);
      continue;
    }
    await step.run(ctx);
    const state = readState(o.backupDir);
    state.steps[step.name] = { doneAt: new Date().toISOString() };
    const ledger = join(o.hubData, "ledger", "work-events.jsonl");
    if (existsSync(ledger)) state.ledgerMtimeMs = statSync(ledger).mtimeMs;
    writeFileSync(join(o.backupDir, STATE_NAME), JSON.stringify(state, null, 2) + "\n");
    log(`${step.name}: done`);
  }
}
