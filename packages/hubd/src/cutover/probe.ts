import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";

export interface ProbeOptions {
  hubData: string;
  hubHost?: string;
  hubPort?: number;
  /** A ledger written within this many ms counts as live. 0 turns the check off. */
  ledgerFreshMs?: number;
  now?: () => number;
  /** A ledger whose mtime is at or below this was last written by a cutover step, not by a live hub. */
  ledgerAcceptedMtimeMs?: number;
}

export const DEFAULT_LEDGER_FRESH_MS = 120_000;

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

const listens = (host: string, port: number): Promise<boolean> =>
  new Promise((ok) => {
    const s = connect({ host, port });
    const done = (v: boolean) => {
      s.destroy();
      ok(v);
    };
    s.setTimeout(1500, () => done(false));
    s.once("connect", () => done(true));
    s.once("error", () => done(false));
  });

/** Every sign that the source hub is still running. Empty = quiet. */
export async function probeLive(o: ProbeOptions): Promise<string[]> {
  const hits: string[] = [];
  const run = join(o.hubData, "run");
  if (existsSync(run)) {
    for (const n of readdirSync(run).filter((f) => f.endsWith(".pid") || f.endsWith(".lock"))) {
      const pid = Number.parseInt(readFileSync(join(run, n), "utf8").trim(), 10);
      if (Number.isInteger(pid) && pid > 0 && alive(pid)) hits.push(`pid file run/${n} names live process ${pid}`);
    }
  }
  if (o.hubPort && (await listens(o.hubHost ?? "127.0.0.1", o.hubPort))) hits.push(`live listener on ${o.hubHost ?? "127.0.0.1"}:${o.hubPort}`);
  const fresh = o.ledgerFreshMs ?? DEFAULT_LEDGER_FRESH_MS;
  const ledger = join(o.hubData, "ledger", "work-events.jsonl");
  if (fresh > 0 && existsSync(ledger) && !(o.ledgerAcceptedMtimeMs !== undefined && statSync(ledger).mtimeMs <= o.ledgerAcceptedMtimeMs)) {
    const age = (o.now?.() ?? Date.now()) - statSync(ledger).mtimeMs;
    if (age < fresh) hits.push(`ledger written ${Math.round(age / 1000)}s ago (< ${Math.round(fresh / 1000)}s)`);
  }
  return hits;
}
