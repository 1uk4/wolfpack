import { MAX_LIMIT_READINGS, type LimitReading } from "@wolfpack/protocol";
import { mkdirSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { WolfLimitsSource } from "../ports/wolf-limits.js";

const POST_TIMEOUT_MS = 10_000;
const AFTER_RESET_MS = 60_000;
const RETRY_MS = [5, 10, 20].map((m) => m * 60_000);
const MAX_TIMER_MS = 2 ** 31 - 1;

type Reset = { provider: string; account?: string | undefined; limit: string; at: number; due: number; tries: number; done?: boolean };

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
  now?: () => Date;
}

export function createLimitsPoster(o: LimitsPosterOptions): { tick(): Promise<void>; stop(): void } {
  let oldHubLogged = false;
  let running: Promise<void> | undefined;
  const remembered = new Map<string, LimitReading[]>();
  const now = () => (o.now ? o.now().getTime() : Date.now());
  let resets: Reset[] = [];
  let next: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  function followResets(startedAt: number, fresh: LimitReading[]): void {
    const readings = [...remembered.values()].flat().filter((r) => r.status === "ok");
    const at = now();
    const same = (a: Pick<Reset, "provider" | "account">, b: Pick<Reset, "provider" | "account">) => a.provider === b.provider && a.account === b.account;
    const replaced = (w: Reset) =>
      readings.some((r) => same(r, w) && Date.parse(r.readAt) >= w.at && !r.limits.some((l) => l.resetsAt !== null && Date.parse(l.resetsAt) <= w.at));
    const waiting = resets.flatMap((w) => {
      if (w.at > startedAt) return fresh.some((r) => r.status === "ok" && same(r, w)) ? [] : [w];
      if (w.due > at) return [w];
      const gap = RETRY_MS[w.tries];
      return gap === undefined ? [] : [{ ...w, due: at + gap, tries: w.tries + 1, done: replaced(w) }];
    });
    const coming = readings.flatMap(({ provider, account, limits }) =>
      limits.flatMap((l) => {
        const reset = l.resetsAt === null ? 0 : Date.parse(l.resetsAt);
        return reset > startedAt ? [{ provider, account, limit: l.id, at: reset, due: reset + AFTER_RESET_MS, tries: 0 }] : [];
      }),
    );
    const keyOf = (r: Reset) => JSON.stringify([r.provider, r.account, r.limit, r.at]);
    resets = [...new Map([...coming, ...waiting].map((r) => [keyOf(r), r])).values()];
    arm();
  }

  function arm(): void {
    clearTimeout(next);
    const delay = Math.min(...resets.map((r) => r.due)) - now();
    if (stopped || !(delay <= MAX_TIMER_MS)) return;
    next = setTimeout(() => void tick(), Math.max(0, delay));
    next.unref?.();
  }

  async function post(readings: LimitReading[]): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      o.postLimits({ machine: o.machine, readings }),
      new Promise<never>((_, rej) => (timer = setTimeout(() => rej(new Error("timed out")), POST_TIMEOUT_MS))),
    ]).finally(() => clearTimeout(timer));
  }

  async function pass(): Promise<void> {
    if (!(await o.enabled())) {
      resets = [];
      return arm();
    }
    const startedAt = now();
    const names = o.wolves.names();
    for (const n of remembered.keys()) if (!names.includes(n)) remembered.delete(n);
    const answers = await Promise.allSettled(names.map((n) => o.wolves.limits(n)));
    answers.forEach((a, i) => a.status === "fulfilled" && remembered.set(names[i]!, a.value));
    const answered = answers.filter((a) => a.status === "fulfilled").length;
    followResets(
      startedAt,
      answers.flatMap((a) => (a.status === "fulfilled" ? a.value : [])),
    );
    if (!answered) return;
    const readings = combined(names.flatMap((n) => remembered.get(n) ?? []));
    if (!readings.length && answered < names.length) return;
    const unknown = names.some((n) => !remembered.has(n));
    if (unknown && !readings.some((r) => r.status === "ok")) return;
    if (!readings.length && !existsSync(o.stateFile)) return;
    await post(readings);
    resets = resets.filter((r) => !r.done);
    arm();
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

  const tick = (): Promise<void> =>
    (running ??= pass()
      .catch(failed)
      .finally(() => (running = undefined)));

  return {
    tick,
    stop() {
      stopped = true;
      clearTimeout(next);
    },
  };
}
