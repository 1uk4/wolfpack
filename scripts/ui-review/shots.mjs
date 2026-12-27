#!/usr/bin/env node
// Before/after screenshots into one self-contained HTML frame (docs: packages/agents/standards/ui-review-frame.md).
//   node scripts/ui-review/shots.mjs --before <url> --after <url> --path <route> --out <frame.html> [--title <text>] [--auth-file <file>]
// Auth (optional): env UI_REVIEW_TOKEN or --auth-file; sent as a bearer header, never printed.
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const VIEWS = [
  { name: "1440", width: 1440, height: 900 },
  { name: "390", width: 390, height: 844 },
];

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

/** shots: [{ view, before: Buffer, after: Buffer }] -> one HTML page, one row per view, Before and After side by side. */
export function buildFrame({ title, shots }) {
  const img = (b) => `<img src="data:image/png;base64,${Buffer.from(b).toString("base64")}" alt="">`;
  const rows = shots
    .map(
      (s) =>
        `<h2>${esc(s.view)}px</h2><div class="row"><figure><figcaption>Before</figcaption>${img(s.before)}</figure><figure><figcaption>After</figcaption>${img(s.after)}</figure></div>`,
    )
    .join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>body{font:14px system-ui;margin:16px}.row{display:flex;gap:12px;align-items:flex-start}figure{margin:0;flex:1}img{max-width:100%}</style></head><body><h1>${esc(title)}</h1>${rows}</body></html>`;
}

function arg(argv, name) {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
}

async function main(argv) {
  const [before, after, path, out] = ["before", "after", "path", "out"].map((n) => arg(argv, n));
  if (!before || !after || !path || !out) {
    console.error("usage: ui-review/shots.mjs --before <url> --after <url> --path <route> --out <frame.html> [--title <text>] [--auth-file <file>]");
    process.exit(2);
  }
  const authFile = arg(argv, "auth-file");
  const token = (authFile ? readFileSync(authFile, "utf8") : (process.env.UI_REVIEW_TOKEN ?? "")).trim();
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
  try {
    const shoot = async (base, v) => {
      const ctx = await browser.newContext({
        viewport: { width: v.width, height: v.height },
        extraHTTPHeaders: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const page = await ctx.newPage();
      await page.goto(new URL(path, base).href, { waitUntil: "networkidle" });
      await page.waitForTimeout(4000);
      const png = await page.screenshot();
      await ctx.close();
      return png;
    };
    const shots = [];
    for (const v of VIEWS) shots.push({ view: v.name, before: await shoot(before, v), after: await shoot(after, v) });
    writeFileSync(out, buildFrame({ title: arg(argv, "title") ?? "UI review", shots }));
    console.log(`wrote ${out}`);
  } finally {
    await browser.close();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main(process.argv.slice(2));
