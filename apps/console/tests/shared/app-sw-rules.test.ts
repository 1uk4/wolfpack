import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

// The rules live in a plain script the worker loads with importScripts; it sets one global.
await import(fileURLToPath(new URL("../../static-shell/public/sw-rules.js", import.meta.url)));
const rules = (globalThis as unknown as { wolfpackSwRules: { routeRequest(r: { method: string; url: string; mode?: string }, origin: string): string; isExpired(cachedAt: number, now: number, maxAgeMs: number): boolean } }).wolfpackSwRules;
const origin = "https://hub.example";
const route = (url: string, method = "GET", mode = "cors") => rules.routeRequest({ method, url, mode }, origin);

describe("service worker routing", () => {
	it("never touches /v1 or the direct path, whatever the method", () => {
		assert.equal(route(`${origin}/v1/prefs/console.settings`), "bypass");
		assert.equal(route(`${origin}/v1/events?types=a`), "bypass");
		assert.equal(route(`${origin}/direct/v1/kb/domains`), "bypass");
		assert.equal(route(`${origin}/v1/pair`, "POST"), "bypass");
	});

	it("leaves other origins and non-GET requests alone", () => {
		assert.equal(route("https://other.example/_next/static/a.js"), "bypass");
		assert.equal(route(`${origin}/`, "POST"), "bypass");
	});

	it("tries the network first for the page, so a new build shows at once", () => {
		assert.equal(route(`${origin}/`, "GET", "navigate"), "network-first");
		assert.equal(route(`${origin}/index.html`), "network-first");
	});

	it("serves hashed build assets from the cache first", () => {
		assert.equal(route(`${origin}/_next/static/chunks/abc123.js`), "cache-first");
	});

	it("uses network first for any other same-origin file (icons, manifest)", () => {
		assert.equal(route(`${origin}/icons/icon-192.png`), "network-first");
	});

	it("expires a cache entry past the lifetime setting", () => {
		assert.equal(rules.isExpired(1000, 2000, 500), true);
		assert.equal(rules.isExpired(1000, 1400, 500), false);
	});
});
