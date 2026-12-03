// Registers the service worker that caches the shell so it loads offline. The cache size and lifetime go in the worker's URL
// (settings, see config.ts). Skipped where there is no worker support or the page is not http(s). The worker never touches /v1.
import { DEFAULT_SW_SETTINGS, type ServiceWorkerSettings } from "./config";

export function registerServiceWorker(settings: Partial<ServiceWorkerSettings> = {}): void {
	if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
	if (!/^https?:$/.test(window.location.protocol)) return;
	const s = { ...DEFAULT_SW_SETTINGS, ...settings };
	const url = `/sw.js?maxEntries=${s.maxEntries}&maxAgeDays=${s.maxAgeDays}`;
	void navigator.serviceWorker.register(url, { scope: "/" }).catch(() => { /* the console works without it, just not offline */ });
}
