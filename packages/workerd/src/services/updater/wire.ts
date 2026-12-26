/** Wiring of the updater into workerd: the subscription file as the updater's settings, the manifest urls, and the auto-update scheduler. */
import { readFileSync } from "node:fs";
import { DEFAULT_MAIN_MANIFEST_URL, DEFAULT_MANIFEST_URL } from "@wolfpack/client/runtime";
import { workerdPort } from "@wolfpack/client/node";
import { writeSubscriptionFile } from "../subscription.js";
import { createUpdater, type Channel, type Subscription, type Updater } from "./updater.js";
import { installRoot, pickAdapter, type ServiceAdapter } from "./adapters.js";
import { allowedManifestOverride, type Fetch } from "./bundle.js";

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

/**
 * WOLFPACK_UPDATE_MANIFEST_URL (tests and local mirrors), read once at start-up. It replaces the manifest url for BOTH channels. Accepted only
 * through the one shared check (`allowedManifestOverride`, bundle.ts: a loopback url or https on github.com); anything else is ignored with a log
 * line and the channel's default manifest stays. Trust: the variable must come from an owner-controlled place (the user unit; on root hosts the
 * oneshot reads it only from root-owned /etc/wolfpack/update.env), never from anything a wolf or a remote caller can write. A loopback manifest
 * also supplies the bundle's sha256, so whoever controls that loopback server controls what installs; the sha256 check still ties the downloaded
 * bytes to the manifest, and bundle urls inside a loopback manifest may be loopback too (bundle.ts).
 */
export function manifestOverride(env: NodeJS.ProcessEnv, log: (m: string) => void = () => {}): string | undefined {
  const raw = env.WOLFPACK_UPDATE_MANIFEST_URL?.trim();
  if (!raw) return undefined;
  if (allowedManifestOverride(raw)) return raw;
  log("updater: ignoring WOLFPACK_UPDATE_MANIFEST_URL (only a loopback url or https://github.com/... is accepted)");
  return undefined;
}

/** The updater for this machine, or undefined where there is no adapter or it is a root host (workerd there only writes a request; see root-update.ts). */
export function createMachineUpdater(o: {
  env: NodeJS.ProcessEnv;
  subscriptionFile: string;
  /** The port workerd listens on (the health check target); default WORKERD_PORT or 7141. */
  port?: number;
  ownDir: string;
  wolves?: { names(): string[]; busy(name: string): Promise<boolean> };
  log?: (m: string) => void;
  /** Test seams: the service adapter and fetch (default: picked from the environment, global fetch). */
  adapter?: ServiceAdapter;
  fetch?: Fetch;
}): Updater | undefined {
  const adapter = o.adapter ?? pickAdapter(o.env);
  if (!adapter || adapter.kind === "systemd-system") return undefined;
  const override = manifestOverride(o.env, o.log);
  if (override)
    o.log?.(`updater: manifest override active: ${override} (channel ${readUpdaterSubscription(o.subscriptionFile).channel}; applies to both channels)`);
  return createUpdater({
    ...(o.fetch ? { fetch: o.fetch } : {}),
    host: o.env.WORKERD_HOST || "127.0.0.1",
    port: o.port ?? workerdPort(o.env),
    root: installRoot(o.env),
    adapter,
    manifestUrl: override ? () => override : manifestUrlFor,
    subscription: () => readUpdaterSubscription(o.subscriptionFile),
    // Omitted mode keeps the stored one.
    saveChannel: (channel) => void writeSubscriptionFile(o.subscriptionFile, { channel }),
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
