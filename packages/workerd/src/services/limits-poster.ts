import type { LimitReading } from "@wolfpack/protocol";
import { mkdirSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { WolfLimitsSource } from "../ports/wolf-limits.js";

const POST_TIMEOUT_MS = 10_000;
const HUB_MAX_READINGS = 32;

function combined(all: LimitReading[]): LimitReading[] {
  const newestFirst = [...all].sort((a, b) => Number(b.status === "ok") - Number(a.status === "ok") || Date.parse(b.readAt) - Date.parse(a.readAt));
  const seen = new Map<string, LimitReading>();
  for (const r of newestFirst) {
    const key = JSON.stringify([r.provider, r.account, r.status]);
    if (!seen.has(key)) seen.set(key, r);
  }
  return [...seen.values()].slice(0, HUB_MAX_READINGS);
}

export interface LimitsPosterOptions {
  machine: string;
  wolves: WolfLimitsSource;
  postLimits?: (body: { machine: string; readings: LimitReading[] }) => Promise<unknown>;
  enabled: () => Promise<boolean>;
  stateFile: string;
  log: (line: string) => void;
}

export function createLimitsPoster(o: LimitsPosterOptions): { tick(): Promise<void> } {
  let oldHubLogged = false;
  let running: Promise<void> | undefined;

  async function post(postLimits: NonNullable<LimitsPosterOptions["postLimits"]>, readings: LimitReading[]): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      postLimits({ machine: o.machine, readings }),
      new Promise<never>((_, rej) => (timer = setTimeout(() => rej(new Error("timed out")), POST_TIMEOUT_MS))),
    ]).finally(() => clearTimeout(timer));
  }

  async function pass(): Promise<void> {
    if (!o.postLimits || !(await o.enabled())) return;
    const answers = await Promise.allSettled(o.wolves.names().map((n) => o.wolves.limits(n)));
    const answered = answers.filter((a) => a.status === "fulfilled");
    if (!answered.length) return;
    const readings = combined(answered.flatMap((a) => a.value));
    if (!readings.length && !existsSync(o.stateFile)) return;
    await post(o.postLimits, readings);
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
