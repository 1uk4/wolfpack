/** Wake / network-change detection: wall-clock gaps (a sleeping process misses its interval) and a polled hash of the interfaces. */
import { createHash } from "node:crypto";
import { networkInterfaces } from "node:os";

export interface WakeOptions {
  onWake: (reason: "wake" | "network") => void;
  /** Gap detector tick. Default 2000 (a wake is seen within 2 s, well inside the hub's 30 s dead window). */
  intervalMs?: number;
  /** A tick that arrives more than this long after it was due (so the gap since the last tick exceeds intervalMs + lateMs, 7 s by default) is a suspected sleep or stall. Default 5000. */
  lateMs?: number;
  /** Network poll. Default 5000: networkInterfaces() is a getifaddrs syscall plus hashing, cheap, but a Wi-Fi roam already costs seconds and the wake path covers sleeps, so 5 s is left as is. */
  netPollMs?: number;
  now?: () => number;
  netHash?: () => string;
}

/** Virtual / transient interfaces that change constantly without the machine's connectivity changing. */
const NOISY_IFACE = /^(awdl|llw|utun|bridge|anpi|docker|veth|vmnet|vboxnet|lo)\d*/i;

export function networkHash(): string {
  const parts: string[] = [];
  for (const [name, addrs] of Object.entries(networkInterfaces()).sort(([a], [b]) => a.localeCompare(b))) {
    if (NOISY_IFACE.test(name)) continue;
    for (const a of addrs ?? []) {
      if (a.internal) continue;
      const v6 = a.family === "IPv6";
      if (v6 && /^fe[89ab]/i.test(a.address)) continue; // link-local
      parts.push(`${name}|${a.family}|${a.address}`);
    }
  }
  return createHash("sha1").update(parts.sort().join("\n")).digest("hex");
}

/** Start monitoring; returns stop(). Timers are unref'd. `tick()`/`poll()` are exposed for tests. */
export function startWakeMonitor(o: WakeOptions): { stop(): void; tick(): void; poll(): void } {
  const interval = o.intervalMs ?? 2000;
  const late = o.lateMs ?? 5000;
  const now = o.now ?? Date.now;
  const hash = o.netHash ?? networkHash;
  let last = now();
  let net = hash();
  const tick = () => {
    const t = now();
    const slept = t - last > interval + late;
    last = t;
    if (slept) o.onWake("wake");
  };
  const poll = () => {
    const h = hash();
    if (h !== net) {
      net = h;
      o.onWake("network");
    }
  };
  const a = setInterval(tick, interval);
  const b = setInterval(poll, o.netPollMs ?? 5000);
  a.unref();
  b.unref();
  return { stop: () => (clearInterval(a), clearInterval(b)), tick, poll };
}
