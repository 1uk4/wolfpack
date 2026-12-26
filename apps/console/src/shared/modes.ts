// The new console's two modes (13-console.md §1, §6): "hub" (the static build served by the hub, against `/v1`) and "direct" (the
// desktop bundle with workerd's `/direct/v1` found at runtime). Nothing else is reachable from the new shell: no relay, wolf-direct,
// hub-reads-only, mock, single-Mac or direct-fallback overlay. Detection only picks the base URL for the SDK's browser client
// (`createBrowserClient({ baseUrl })`); the direct path takes the same hub-signed `wpt1.` token as the hub (decision 0034), so no
// separate token or session window exists. Nothing is switched on by detection beyond one health probe.
export type ConsoleMode = "hub" | "direct";

export interface ModeSettings {
  /** True when running inside the desktop bundle. Outside it the answer is always "hub" and no probe is made. */
  desktopBundle: boolean;
  /** Workerd's origin, e.g. `http://127.0.0.1:7141`. A setting, not a constant; unset means no probe. */
  directOrigin?: string;
  /** Path probed on that origin (default `/healthz`, workerd's unauthenticated health route). A setting. */
  probePath?: string;
  /** Probe timeout (default 1500 ms). */
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export interface DetectedMode {
  mode: ConsoleMode;
  /** The base URL for `createBrowserClient`: "" (same origin, the hub) or `<directOrigin>/direct`. */
  baseUrl: string;
}

const HUB: DetectedMode = { mode: "hub", baseUrl: "" };

/** Probes `<directOrigin><probePath>` once. Any failure, non-2xx or timeout leaves the console in hub mode. */
export async function detectMode(s: ModeSettings): Promise<DetectedMode> {
  if (!s.desktopBundle || !s.directOrigin) return HUB;
  const origin = s.directOrigin.replace(/\/+$/, "");
  const f = s.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  try {
    const res = await f(`${origin}${s.probePath ?? "/healthz"}`, { signal: AbortSignal.timeout(s.timeoutMs ?? 1500) });
    return res.ok ? { mode: "direct", baseUrl: `${origin}/direct` } : HUB;
  } catch {
    return HUB;
  }
}
