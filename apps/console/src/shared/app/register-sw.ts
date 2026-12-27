// Registers the service worker that caches the shell so it loads offline. The cache size and lifetime go in the worker's URL
// (settings, see config.ts). Skipped where there is no worker support or the page is not http(s). The worker never touches /v1.
// Not in development: `next dev` chunk URLs are not reliably content-hashed and a reused preview port keeps the origin, so a cache-first
// worker would serve old chunks. There any existing worker and its caches are removed instead (work-wolfpack-KeuNKns).
import { DEFAULT_SW_SETTINGS, type ServiceWorkerSettings } from "./config";

/** The browser pieces the decision touches; tests pass stubs. */
export interface SwEnv {
  production: boolean;
  serviceWorker: Pick<ServiceWorkerContainer, "register" | "getRegistrations">;
  caches?: Pick<CacheStorage, "keys" | "delete"> | undefined;
}

export function applyServiceWorkerPolicy(env: SwEnv, settings: Partial<ServiceWorkerSettings> = {}): void {
  if (env.production) {
    const s = { ...DEFAULT_SW_SETTINGS, ...settings };
    const url = `/sw.js?maxEntries=${s.maxEntries}&maxAgeDays=${s.maxAgeDays}`;
    void env.serviceWorker.register(url, { scope: "/" }).catch(() => {
      /* the console works without it, just not offline */
    });
    return;
  }
  void (async () => {
    for (const r of await env.serviceWorker.getRegistrations()) await r.unregister();
    if (env.caches) for (const k of await env.caches.keys()) await env.caches.delete(k);
  })().catch(() => {
    /* best effort */
  });
}

export function registerServiceWorker(settings: Partial<ServiceWorkerSettings> = {}): void {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  if (!/^https?:$/.test(window.location.protocol)) return;
  applyServiceWorkerPolicy(
    { production: process.env.NODE_ENV === "production", serviceWorker: navigator.serviceWorker, caches: typeof caches === "undefined" ? undefined : caches },
    settings,
  );
}
