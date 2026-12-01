#!/usr/bin/env node
// 390px smoke test (work-wolfpack-HtF2p4H). Needs a built console (`pnpm build`) and a chromium
// (`pnpm exec playwright-core install chromium`). Starts `next start` on a free port (SMOKE_PORT to pin one) with no hub,
// loads each main route at 390x844 and fails on: horizontal overflow, a composer outside the viewport, an uncaught page error.
// No hub or wolfd is started: the console renders from its own empty-state answers (MockConsoleClient).
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const W = 390;
const H = 844;

// composer: the route must show a composer, every visible one inside the viewport. ready: a testid that means the page rendered.
const ROUTES = [
	{ path: "/", composer: true },
	{ path: "/work", composer: true },
	{ path: "/graph", composer: false, ready: "graph-open-sidebar" },
	{ path: "/pack", composer: false, ready: "pack-page" },
	{ path: "/settings", composer: false, ready: "pack-page" },
	{ path: "/chat/new", composer: true },
];

// The long-lived streams the console opens (SSE); aborted so the load settles.
const STREAMS = /\/api\/(events|activity\/stream|health\/stream|wolves\/[^/]+\/events|wolves\/[^/]+\/threads\/[^/]+\/stream)(\?|$)/;

/** A free port: SMOKE_PORT when set, else one the OS hands out. Fails fast if the pinned one is taken. */
function freePort() {
	const want = process.env.SMOKE_PORT ? Number(process.env.SMOKE_PORT) : 0;
	return new Promise((resolve, reject) => {
		const s = createServer();
		s.once("error", (e) => reject(new Error(`port ${want || "any"} unavailable: ${e.message}`)));
		s.listen(want, "127.0.0.1", () => {
			const { port } = s.address();
			s.close(() => resolve(port));
		});
	});
}

const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const home = mkdtempSync(join(tmpdir(), "smoke390-"));
// Nothing may point the console at a real hub or wolf (createConsoleClient keys off these): it must fall back to the mock.
const env = { ...process.env, HOME: home, WOLFPACK_HOME: home, NEXT_TELEMETRY_DISABLED: "1" };
for (const k of ["WOLFPACK_API_URL", "WOLFPACK_HUB_URL", "WOLFPACK_HUB_TOKEN", "WOLFPACK_HUB_KEY", "WOLFPACK_SINGLE_MAC"]) delete env[k];
const server = spawn(join(root, "node_modules/.bin/next"), ["start", "-p", String(port), "-H", "127.0.0.1"], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
let serverLog = "";
server.stdout.on("data", (d) => (serverLog += d));
server.stderr.on("data", (d) => (serverLog += d));
const exited = new Promise((r) => server.once("exit", r));

let stopping;
/** SIGTERM, then SIGKILL after 5 s; resolves once the child is gone. */
function stopServer() {
	stopping ??= (async () => {
		if (server.exitCode === null && server.signalCode === null) {
			server.kill("SIGTERM");
			const t = setTimeout(() => server.kill("SIGKILL"), 5000);
			await exited;
			clearTimeout(t);
		}
	})();
	return stopping;
}
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => void stopServer().then(() => process.exit(130)));
process.on("exit", () => {
	if (server.exitCode === null && server.signalCode === null) server.kill("SIGKILL");
});

async function waitUp() {
	for (let i = 0; i < 60; i++) {
		if (server.exitCode !== null || server.signalCode !== null) throw new Error(`next start exited before ready:\n${serverLog}`);
		try {
			const res = await fetch(base + "/", { signal: AbortSignal.timeout(3000) });
			if (res.status < 500) return;
		} catch {
			// not up yet
		}
		await new Promise((r) => setTimeout(r, 500));
	}
	throw new Error(`next start not up after 30s:\n${serverLog}`);
}

/** Runs in the page. */
function measure() {
	const iw = window.innerWidth;
	const de = document.documentElement;
	const rendered = (e) => {
		const s = getComputedStyle(e);
		return s.display !== "none" && s.visibility !== "hidden";
	};
	// A visible element sticking out past the right edge. Only DESCENDANTS of an overflow-x auto/scroll box are exempt (the scroller's own box must fit).
	const wide = [...document.body.querySelectorAll("*")].filter((e) => {
		const r = e.getBoundingClientRect();
		if (r.width === 0 || r.height === 0 || r.right <= iw + 1 || r.left >= iw || !rendered(e)) return false;
		for (let a = e.parentElement; a && a !== document.body; a = a.parentElement) {
			const s = getComputedStyle(a);
			if (s.display === "none" || s.visibility === "hidden" || s.overflowX === "auto" || s.overflowX === "scroll") return false;
		}
		return true;
	});
	const composers = [...document.querySelectorAll('[data-testid="composer"]')].filter(rendered).map((e) => {
		const r = e.getBoundingClientRect();
		return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, w: r.width };
	});
	return {
		innerWidth: iw,
		docW: de.scrollWidth,
		bodyW: document.body.scrollWidth,
		wideCount: wide.length,
		wide: wide.slice(0, 3).map((e) => `${e.tagName.toLowerCase()}${e.dataset.testid ? `[${e.dataset.testid}]` : ""}.${String(e.className).slice(0, 60)} right=${Math.round(e.getBoundingClientRect().right)}`),
		composers,
	};
}

const failures = [];
let browser;
try {
	await waitUp();
	browser = await chromium.launch();
	const ctx = await browser.newContext({ viewport: { width: W, height: H }, hasTouch: true, isMobile: true });
	await ctx.route(STREAMS, (route) => route.abort());
	for (const { path, composer, ready } of ROUTES) {
		const page = await ctx.newPage();
		const errors = [];
		page.on("pageerror", (e) => errors.push(e.message));
		await page.goto(base + path, { waitUntil: "load" });
		const bad = [];
		try {
			await page.waitForSelector(`[data-testid="${composer ? "composer" : ready}"]`, { state: "attached", timeout: 15000 });
		} catch {
			bad.push(`ready marker ${composer ? "composer" : ready} never appeared`);
		}
		await page.waitForTimeout(300); // short settle for layout effects after the marker
		const m = await page.evaluate(measure);
		if (m.innerWidth !== W) bad.push(`innerWidth ${m.innerWidth} !== ${W} (layout viewport widened, overflow would be hidden)`);
		if (m.docW > W) bad.push(`document scrollWidth ${m.docW} > ${W}`);
		if (m.bodyW > W) bad.push(`body scrollWidth ${m.bodyW} > ${W}`);
		if (m.wideCount) bad.push(`${m.wideCount} element(s) past the right edge, first: ${m.wide.join("; ")}`);
		if (composer) {
			if (m.composers.length === 0) bad.push("no visible composer");
			for (const c of m.composers) {
				if (c.w === 0 || c.left < -0.5 || c.right > W + 0.5 || c.top < 0 || c.bottom > H + 0.5) bad.push(`composer outside viewport (${JSON.stringify(c)})`);
			}
		}
		for (const e of errors) bad.push(`page error: ${e}`);
		console.log(`${bad.length ? "FAIL" : "ok  "} ${path}`);
		for (const b of bad) console.log(`     ${b}`);
		if (bad.length) failures.push(path);
		await page.close();
	}
} catch (e) {
	console.error(e);
	failures.push("harness");
} finally {
	await browser?.close();
	await stopServer();
}
if (failures.length) {
	console.error(`smoke-390 failed: ${failures.join(", ")}`);
	process.exit(1);
}
console.log("smoke-390 passed");
