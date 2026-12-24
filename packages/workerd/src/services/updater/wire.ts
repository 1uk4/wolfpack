/** Wiring of the updater into workerd: the subscription file as the updater's settings, the manifest urls, and the auto-update scheduler. */
import { readFileSync } from "node:fs";
import { DEFAULT_MAIN_MANIFEST_URL, DEFAULT_MANIFEST_URL } from "@wolfpack/client/runtime";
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

/** The updater for this machine, or undefined where there is no adapter or it is a root host (update.apply covers those until systemd-system lands). */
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
 * Auto-update: every `everyMs` run the same update flow with trigger auto, only when the machine's mode is auto. `run` itself refuses in source
 * mode and while a failed update is unacknowledged. Returns the stop function.
 */
export function startAutoUpdate(updater: Updater, subscription: () => Subscription, everyMs = 30 * 60_000): () => void {
  const tick = () => {
    if (subscription().mode === "auto") updater.run({ trigger: "auto" });
  };
  const t = setInterval(tick, everyMs);
  t.unref();
  return () => clearInterval(t);
}
