import { MAX_LIMIT_READINGS, type LimitReading } from "@wolfpack/protocol";
import { mkdirSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { WolfLimitsSource } from "../ports/wolf-limits.js";

const POST_TIMEOUT_MS = 10_000;

function combined(all: LimitReading[]): LimitReading[] {
  const newestFirst = [...all].sort((a, b) => Number(b.status === "ok") - Number(a.status === "ok") || Date.parse(b.readAt) - Date.parse(a.readAt));
  const seen = new Map<string, LimitReading>();
  for (const r of newestFirst) {
    const key = JSON.stringify([r.provider, r.account, r.status]);
    if (!seen.has(key)) seen.set(key, r);
  }
  return [...seen.values()].slice(0, MAX_LIMIT_READINGS);
}

export interface LimitsPosterOptions {
  machine: string;
  wolves: WolfLimitsSource;
  postLimits: (body: { machine: string; readings: LimitReading[] }) => Promise<unknown>;
  enabled: () => Promise<boolean>;
  stateFile: string;
  log: (line: string) => void;
}

export function createLimitsPoster(o: LimitsPosterOptions): { tick(): Promise<void> } {
  let oldHubLogged = false;
  let running: Promise<void> | undefined;
  const remembered = new Map<string, LimitReading[]>();

  async function post(readings: LimitReading[]): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      o.postLimits({ machine: o.machine, readings }),
      new Promise<never>((_, rej) => (timer = setTimeout(() => rej(new Error("timed out")), POST_TIMEOUT_MS))),
    ]).finally(() => clearTimeout(timer));
  }

  async function pass(): Promise<void> {
    if (!(await o.enabled())) return;
    const names = o.wolves.names();
    for (const n of remembered.keys()) if (!names.includes(n)) remembered.delete(n);
    const answers = await Promise.allSettled(names.map((n) => o.wolves.limits(n)));
    answers.forEach((a, i) => a.status === "fulfilled" && remembered.set(names[i]!, a.value));
    const answered = answers.filter((a) => a.status === "fulfilled").length;
    if (!answered) return;
    const readings = combined(names.flatMap((n) => remembered.get(n) ?? []));
    if (!readings.length && answered < names.length) return;
    const unknown = names.some((n) => !remembered.has(n));
    if (unknown && !readings.some((r) => r.status === "ok")) return;
    if (!readings.length && !existsSync(o.stateFile)) return;
    await post(readings);
    if (!readings.length) return rmSync(o.stateFile, { force: true });
    mkdirSync(dirname(o.stateFile), { recursive: true });
    writeFileSync(o.stateFile, "");
  }

  function failed(e: unknown): void {
    const status = (e as { status?: unknown } | null)?.status;
    if (status === 404) {
      if (!oldHubLogged) o.log("[workerd] limits: the hub has no limits route yet, update the hub to see plan limits");
      oldHubLogged = true;
      return;
    }
    o.log(`[workerd] limits: post failed, will retry (${typeof status === "number" ? status : e instanceof Error ? e.name : "error"})`);
  }

  return {
    tick: () =>
      (running ??= pass()
        .catch(failed)
        .finally(() => (running = undefined))),
  };
}
