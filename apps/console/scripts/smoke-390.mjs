#!/usr/bin/env node
// 390px smoke test (work-wolfpack-HtF2p4H, repointed at the static shell by work-wolfpack-Ys7efDY).
// Needs a built shell (`pnpm --filter @wolfpack/console build:static`) and a chromium (`pnpm exec playwright-core install chromium`).
// Serves static-shell/out with a tiny node http server on a free port (SMOKE_PORT to pin one), no hub: the shell renders its
// own unpaired/offline state. Loads each main hash route at 390x844 and fails on: horizontal overflow, an uncaught page
// error, or a missing ready marker (pane-host). No composer check: with no hub no thread is
// attached, so the floating chat bar shows only its icon, never a composer.
import { createServer } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "static-shell/out");
const W = 390;
const H = 844;

// Ready marker for every route: the shell's pane host. With no hub the shell is unpaired and shows its pair screen in place of the page views, so the per-page ids never render here.
const ROUTES = [
  { path: "/#/threads" },
  { path: "/#/work" },
  { path: "/#/graph" },
  { path: "/#/pack" },
  { path: "/#/settings" },
  { path: "/#/kb" },
  { path: "/#/activity" },
];

const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".txt": "text/plain",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
};
if (!existsSync(join(out, "index.html"))) {
  console.error("static-shell/out missing: run `pnpm --filter @wolfpack/console build:static` first");
  process.exit(1);
}
const server = createServer((q, r) => {
  let p = decodeURIComponent((q.url ?? "/").split("?")[0]);
  if (p.endsWith("/")) p += "index.html";
  const f = join(out, p);
  if (f.startsWith(out) && existsSync(f) && statSync(f).isFile()) {
    r.setHeader("content-type", TYPES[extname(f)] ?? "application/octet-stream");
    r.end(readFileSync(f));
  } else {
    r.statusCode = 404;
    r.end();
  }
});
await new Promise((res, rej) => {
  server.once("error", rej);
  server.listen(process.env.SMOKE_PORT ? Number(process.env.SMOKE_PORT) : 0, "127.0.0.1", res);
});
const base = `http://127.0.0.1:${server.address().port}`;
const stopServer = () => new Promise((r) => server.close(r));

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
  return {
    innerWidth: iw,
    docW: de.scrollWidth,
    bodyW: document.body.scrollWidth,
    wideCount: wide.length,
    wide: wide
      .slice(0, 3)
      .map(
        (e) =>
          `${e.tagName.toLowerCase()}${e.dataset.testid ? `[${e.dataset.testid}]` : ""}.${String(e.className).slice(0, 60)} right=${Math.round(e.getBoundingClientRect().right)}`,
      ),
  };
}

const failures = [];
let browser;
try {
  browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, hasTouch: true, isMobile: true });
  for (const { path } of ROUTES) {
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(base + path, { waitUntil: "load" });
    const bad = [];
    try {
      await page.waitForSelector('[data-testid="pane-host"]', { state: "attached", timeout: 15000 });
    } catch {
      bad.push(`ready marker pane-host never appeared`);
    }
    await page.waitForTimeout(300); // short settle for layout effects after the marker
    const m = await page.evaluate(measure);
    if (m.innerWidth !== W) bad.push(`innerWidth ${m.innerWidth} !== ${W} (layout viewport widened, overflow would be hidden)`);
    if (m.docW > W) bad.push(`document scrollWidth ${m.docW} > ${W}`);
    if (m.bodyW > W) bad.push(`body scrollWidth ${m.bodyW} > ${W}`);
    if (m.wideCount) bad.push(`${m.wideCount} element(s) past the right edge, first: ${m.wide.join("; ")}`);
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
