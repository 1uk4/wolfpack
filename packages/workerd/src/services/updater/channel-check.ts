/**
 * A read-only channel check, for hosts where nothing else refreshes "is there an update": a healthy run leaves status.json at "healthy", which would
 * read "updated" forever. workerd fetches the channel manifest itself and keeps the result in memory; it writes nothing and never starts an update.
 */
import { compareVersions, type UpdateState } from "@wolfpack/client/runtime";
import { fetchBundleEntry, type Fetch } from "./bundle.js";
import { toUpdateState, type UpdateStatus } from "./status.js";

export interface ChannelCheckResult {
  /** The channel's bundle version, or null when its manifest has no bundle. */
  latest: string | null;
  at: string;
  /** The channel the manifest was read for. */
  channel: "stable" | "main";
}

export interface ChannelCheck {
  /** The last good result for the channel the machine is on now; a channel not checked yet starts a check. */
  result(): ChannelCheckResult | undefined;
  /** Settles when the first check has finished (ok or not). */
  first: Promise<void>;
  stop(): void;
}

/** Checks at start and then every `everyMs` (the user-install updater's 30 minutes). A failed check keeps the last good result. */
export function startChannelCheck(o: {
  channel: () => "stable" | "main";
  manifestUrl: (c: "stable" | "main") => string;
  fetch?: Fetch;
  everyMs?: number;
  /** False: no fetch and no result (mode off, source mode). Default: always on. */
  enabled?: () => boolean;
  now?: () => number;
}): ChannelCheck {
  let last: ChannelCheckResult | undefined;
  let busy = false;
  let tried: "stable" | "main" | undefined;
  const enabled = o.enabled ?? (() => true);
  const run = async (): Promise<void> => {
    // A hung fetch never overlaps the next tick.
    if (busy || !enabled()) return;
    busy = true;
    const channel = o.channel();
    tried = channel;
    try {
      const e = await fetchBundleEntry(o.manifestUrl(channel), o.fetch ?? fetch);
      last = { channel, latest: e?.version ?? null, at: new Date((o.now ?? Date.now)()).toISOString() };
    } catch {
      /* offline or a bad manifest: keep the last result */
    } finally {
      busy = false;
    }
  };
  const first = run();
  const t = setInterval(() => void run(), o.everyMs ?? 30 * 60_000);
  t.unref();
  const result = (): ChannelCheckResult | undefined => {
    if (!enabled()) return undefined;
    const channel = o.channel();
    // Once per switch, not once per call: an offline machine waits for the next tick.
    if (channel !== tried) void run();
    return last?.channel === channel ? last : undefined;
  };
  return { result, first, stop: () => clearInterval(t) };
}

/**
 * The presence state with a channel check. The updater's status.json wins while a run is in flight and after a failure or rollback (kept until the next
 * run); otherwise idle, or available when the channel's bundle is newer than the running one (the updater's downgrade rule: only strictly newer).
 */
export function checkedUpdateState(
  status: UpdateStatus | undefined,
  check: ChannelCheckResult | undefined,
  ctx: { host: string; current: string | null; channel: "stable" | "main" | null; previous: string | null; auto: boolean },
): UpdateState {
  if (status && status.state !== "idle" && status.state !== "healthy") return toUpdateState(status, ctx)!;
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
    auto: ctx.auto ? "on" : "off",
    previous: ctx.previous,
  };
}
