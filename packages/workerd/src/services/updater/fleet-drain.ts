import { randomBytes } from "node:crypto";
import type { DrainRequest, DrainStatus, DrainWait } from "@wolfpack/protocol";
import type { WaitingOn } from "./status.js";

export interface RunningWork {
  title?: string;
  subagent?: boolean;
}
export interface Wolves {
  names(): string[];
  busy(name: string): Promise<boolean | RunningWork[]>;
  drain?(name: string, request: DrainRequest): Promise<DrainStatus | "unsupported">;
  undrain?(name: string, id: string): Promise<void>;
}

export interface Look {
  ready: boolean;
  expired: boolean;
  on: WaitingOn[];
  interruptsAt?: number;
}

interface WolfView {
  drains: boolean;
  busy: boolean;
  loopLeft: boolean;
  drained: boolean;
  on: WaitingOn[];
}

const LEASE_SECONDS = 60;
const HOLD_ALL_MS = 5 * 60_000;
const WAKE_GRACE_MS = 60_000;
const RELEASE_RETRIES = 10;
const RELEASE_RETRY_MS = 5_000;
const TOOL_NAME = /^[\w.:-]{1,64}$/;

const cut = (title: string): string => {
  const c = Array.from(title);
  return c.length > 60 ? `${c.slice(0, 59).join("")}…` : title;
};

const named = (wolf: string, w: RunningWork): WaitingOn => ({
  wolf,
  ...(w.title ? { what: cut(w.title) } : {}),
  ...(w.subagent ? { subagent: true } : {}),
});

const finishing = (wolf: string, w: DrainWait): WaitingOn => ({
  wolf,
  kind: w.kind,
  ...(w.title ? { title: cut(w.title) } : {}),
  ...(w.what && TOOL_NAME.test(w.what) ? { what: w.what } : {}),
  ...(w.subagent ? { subagent: true } : {}),
});

export function createFleetDrain(o: { wolves: Wolves | undefined; now: () => number; sleep: (ms: number) => Promise<void>; limitMs: number }) {
  const id = `update-${o.now()}-${randomBytes(4).toString("hex")}`;
  const drains = new Set<string>();
  const asked = new Set<string>();
  let hold: DrainRequest["hold"] = "loops";
  let until: number | undefined;
  let seen: number | undefined;
  let lease = LEASE_SECONDS;
  let looking: Promise<unknown> = Promise.resolve();
  let released = false;

  async function busyView(wolf: string): Promise<WolfView> {
    const r = await o.wolves!.busy(wolf).catch(() => false as const);
    const busy = r !== false;
    const on = r === false ? [] : r === true || r.length === 0 ? [{ wolf }] : r.map((w) => named(wolf, w));
    return { drains: drains.has(wolf), busy, loopLeft: busy, drained: !busy, on };
  }

  async function view(wolf: string, leaseSeconds: number): Promise<WolfView> {
    if (!o.wolves!.drain || released) return busyView(wolf);
    asked.add(wolf);
    const limitSeconds = Math.max(1, Math.ceil((until! - o.now()) / 1000));
    const s = await o.wolves!.drain(wolf, { id, hold, leaseSeconds, limitSeconds }).catch(() => undefined);
    if (s === "unsupported") {
      drains.delete(wolf);
      asked.delete(wolf);
    }
    if (!s || s === "unsupported" || !s.draining) return busyView(wolf);
    drains.add(wolf);
    const drained = s.state === "drained";
    const on = s.waiting.map((w) => finishing(wolf, w));
    return {
      drains: true,
      busy: !drained,
      loopLeft: s.waiting.some((w) => w.kind === "loop"),
      drained,
      on: on.length > 0 || drained || hold === "loops" ? on : [{ wolf }],
    };
  }

  const ask = (leaseSeconds: number): Promise<WolfView[]> => {
    lease = leaseSeconds;
    const views = Promise.all((o.wolves?.names() ?? []).map((wolf) => view(wolf, leaseSeconds)));
    looking = views;
    return views;
  };

  const level = (views: WolfView[]): DrainRequest["hold"] =>
    until! - o.now() <= HOLD_ALL_MS || !views.some((v) => (v.drains ? v.loopLeft : v.busy)) ? "all" : "loops";

  return {
    async look(leaseSeconds = LEASE_SECONDS): Promise<Look> {
      seen ??= o.now();
      until ??= o.now() + o.limitMs;
      let views = await ask(leaseSeconds);
      if (o.now() - seen > LEASE_SECONDS * 1000) until = Math.max(until, o.now() + WAKE_GRACE_MS);
      seen = o.now();
      if (drains.size > 0 && level(views) !== hold) {
        hold = level(views);
        views = await ask(leaseSeconds);
      }
      const blocked = views.some((v) => !v.drains && v.busy);
      const drained = views.every((v) => v.drained) && (drains.size === 0 || hold === "all");
      const expired = o.now() >= until;
      return {
        expired,
        ready: expired ? !blocked : drained,
        on: views.flatMap((v) => v.on),
        ...(blocked ? {} : { interruptsAt: until }),
      };
    },
    async extend(leaseSeconds: number): Promise<void> {
      if (asked.size > 0) await ask(leaseSeconds);
    },
    async holdForRestart(leaseSeconds: number): Promise<void> {
      hold = "all";
      lease = leaseSeconds;
      const holds = Promise.all([...asked].map((wolf) => o.wolves?.drain?.(wolf, { id, hold, leaseSeconds }).catch(() => {})));
      looking = holds;
      await holds;
    },
    async release(): Promise<void> {
      released = true;
      await looking;
      let held = [...asked];
      asked.clear();
      for (let retries = lease > LEASE_SECONDS ? RELEASE_RETRIES : 0; held.length > 0; retries--) {
        const failed = await Promise.all(
          held.map((wolf) =>
            o.wolves?.undrain?.(wolf, id).then(
              () => [],
              () => [wolf],
            ),
          ),
        );
        held = failed.flatMap((f) => f ?? []);
        if (retries === 0 || held.length === 0) return;
        await o.sleep(RELEASE_RETRY_MS);
      }
    },
  };
}
