// Runtime config of the static console. The hub-served build needs none (defaults). The desktop bundle sets `window.__WOLFPACK_CONSOLE__`
// before the app loads (a small script the bundle injects). Nothing is switched on by it beyond what detectMode does.
import type { ModeSettings } from "../modes";

export interface ServiceWorkerSettings {
  /** Most files kept in the shell cache (default 100). */
  maxEntries: number;
  /** Days a cached asset is trusted (default 30). */
  maxAgeDays: number;
}

export interface RuntimeConfig {
  desktopBundle: boolean;
  directOrigin?: string;
  probePath?: string;
  /** Failures lasting this long turn "Reconnecting" into "Unreachable since" (default 15 s). */
  unreachableAfterMs?: number;
  /** How often to check the hub while it is answering (default 30 s). */
  probeIntervalMs?: number;
  /** How often to check the hub while it is Reconnecting or Unreachable (default 5 s). */
  retryProbeMs?: number;
  serviceWorker?: Partial<ServiceWorkerSettings>;
  snapshots?: { maxAgeMs?: number; maxEntries?: number };
}

export const DEFAULT_SW_SETTINGS: ServiceWorkerSettings = { maxEntries: 100, maxAgeDays: 30 };
export const DEFAULT_PROBE_INTERVAL_MS = 30_000;
export const DEFAULT_RETRY_PROBE_MS = 5_000;

export function readRuntimeConfig(): RuntimeConfig {
  const injected = (globalThis as { __WOLFPACK_CONSOLE__?: Partial<RuntimeConfig> }).__WOLFPACK_CONSOLE__;
  return { desktopBundle: false, ...injected };
}

export function modeSettings(c: RuntimeConfig): ModeSettings {
  return {
    desktopBundle: c.desktopBundle,
    ...(c.directOrigin !== undefined ? { directOrigin: c.directOrigin } : {}),
    ...(c.probePath !== undefined ? { probePath: c.probePath } : {}),
  };
}
