/** Wiring of the updater into workerd: the subscription file as the updater's settings, the manifest urls, and the auto-update scheduler. */
import { readFileSync } from "node:fs";
import { DEFAULT_MAIN_MANIFEST_URL, DEFAULT_MANIFEST_URL } from "@wolfpack/client/runtime";
import { workerdPort } from "@wolfpack/client/node";
import { createUpdater, type Channel, type Subscription, type Updater } from "./updater.js";
import { installRoot, pickAdapter } from "./adapters.js";

/** release-channel.json: channel (default stable), mode (default button), runtime (default bundle). A missing or corrupt file means the defaults. */
export function readUpdaterSubscription(file: string): Subscription {
  try {
    const s = JSON.parse(readFileSync(file, "utf8")) as { channel?: unknown; mode?: unknown; runtime?: unknown } | null;
    return {
      channel: s?.channel === "main" ? "main" : "stable",
      mode: s?.mode === "off" || s?.mode === "auto" ? s.mode : "button",
      runtime: s?.runtime === "source" ? "source" : "bundle",
    };
  } catch {
    return { channel: "stable", mode: "button", runtime: "bundle" };
  }
}

export const manifestUrlFor = (c: Channel): string => (c === "main" ? DEFAULT_MAIN_MANIFEST_URL : DEFAULT_MANIFEST_URL);

/** The updater for this machine, or undefined where there is no adapter or it is a root host (workerd there only writes a request; see root-update.ts). */
export function createMachineUpdater(o: {
  env: NodeJS.ProcessEnv;
  subscriptionFile: string;
  ownDir: string;
  wolves?: { names(): string[]; busy(name: string): Promise<boolean> };
  log?: (m: string) => void;
}): Updater | undefined {
  const adapter = pickAdapter(o.env);
  if (!adapter || adapter.kind === "systemd-system") return undefined;
  return createUpdater({
    host: o.env.WORKERD_HOST || "127.0.0.1",
    port: workerdPort(o.env),
    root: installRoot(o.env),
    adapter,
    manifestUrl: manifestUrlFor,
    subscription: () => readUpdaterSubscription(o.subscriptionFile),
    ownDir: o.ownDir,
    ...(o.wolves ? { wolves: o.wolves } : {}),
    ...(o.log ? { log: o.log } : {}),
  });
}

/**
 * Auto-update: the first tick runs shortly after start-up, then every `everyMs`. A tick (a) finishes an update that is waiting for idle wolves in
 * any mode but off (the owner already asked for it), and (b) starts a new one only in auto mode. `run` itself refuses in source mode and after an
 * install failure or rollback nobody acknowledged (a transient manifest/network failure does not block). Returns the stop function.
 */
export function startAutoUpdate(updater: Updater, subscription: () => Subscription, everyMs = 30 * 60_000, firstMs = 60_000): () => void {
  const tick = () => {
    void updater.resume().catch(() => {}); // a watchdog that died after start-up is reconciled here too (resume never acts while its heartbeat is fresh)
    const sub = subscription();
    if (sub.mode === "off") return;
    const st = updater.status();
    if (st?.state === "waiting-idle" && st.pendingIdle) {
      updater.run({ trigger: st.trigger === "auto" ? "auto" : "button", ...(st.trigger === "channel" && st.channel ? { channel: st.channel } : {}) });
      return;
    }
    if (sub.mode === "auto") updater.run({ trigger: "auto" });
  };
  let t: ReturnType<typeof setInterval> | undefined;
  const first = setTimeout(() => {
    tick();
    t = setInterval(tick, everyMs);
    t.unref();
  }, firstMs);
  first.unref();
  return () => {
    clearTimeout(first);
    if (t) clearInterval(t);
  };
}
