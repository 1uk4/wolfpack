/**
 * Root host past the cutover: a read-only channel check. The root oneshot writes status.json only when it runs, so a healthy run would read
 * "updated" forever. workerd (non-root) fetches the channel manifest itself and keeps the result in memory; it writes nothing under the install root.
 * The manifest is the channel's default url: the loopback override lives in root-only /etc/wolfpack/update.env, which workerd cannot read.
 */
import { compareVersions, type UpdateState } from "@wolfpack/client/runtime";
import { fetchBundleEntry, type Fetch } from "./bundle.js";
import { toUpdateState, type UpdateStatus } from "./status.js";

export interface RootCheckResult {
  /** The channel's bundle version, or null when the manifest could not be read. */
  latest: string | null;
  at: string;
}

export interface RootCheck {
  result(): RootCheckResult | undefined;
  /** Settles when the first check has finished (ok or not). */
  first: Promise<void>;
  stop(): void;
}

/** Checks at start and then every `everyMs` (the user-install updater's 30 minutes). A failed check keeps the last good result. */
export function startRootCheck(o: {
  channel: () => "stable" | "main";
  manifestUrl: (c: "stable" | "main") => string;
  fetch?: Fetch;
  everyMs?: number;
  now?: () => number;
}): RootCheck {
  let last: RootCheckResult | undefined;
  let busy = false;
  const run = async (): Promise<void> => {
    // A hung fetch never overlaps the next tick.
    if (busy) return;
    busy = true;
    try {
      const e = await fetchBundleEntry(o.manifestUrl(o.channel()), o.fetch ?? fetch);
      last = { latest: e.version, at: new Date((o.now ?? Date.now)()).toISOString() };
    } catch {
      /* offline or a bad manifest: keep the last result */
    } finally {
      busy = false;
    }
  };
  const first = run();
  const t = setInterval(() => void run(), o.everyMs ?? 30 * 60_000);
  t.unref();
  return { result: () => last, first, stop: () => clearInterval(t) };
}

/**
 * The root host's presence state. The oneshot's status.json wins while a run is in flight and after a failure or rollback (kept until the next run);
 * otherwise idle, or available when the channel's bundle is newer than the running one (the same downgrade rule as the updater: only strictly newer).
 */
export function rootUpdateState(
  status: UpdateStatus | undefined,
  check: RootCheckResult | undefined,
  ctx: { host: string; current: string | null; channel: "stable" | "main" | null; previous: string | null },
): UpdateState {
  const base = { host: ctx.host, current: ctx.current, channel: ctx.channel, auto: false };
  if (status && status.state !== "idle" && status.state !== "healthy") return toUpdateState(status, { ...base, previous: ctx.previous })!;
  const newer = !!check?.latest && !!ctx.current && compareVersions(ctx.current, check.latest) === -1;
  return {
    target: "pack",
    host: ctx.host,
    state: newer ? "available" : "idle",
    current: ctx.current,
    latest: newer ? check!.latest : (ctx.current ?? null),
    progress: null,
    lastCheck: check?.at ?? status?.updatedAt ?? null,
    channel: ctx.channel,
    auto: "off",
    previous: ctx.previous,
  };
}
