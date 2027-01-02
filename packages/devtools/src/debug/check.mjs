import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const WAIT = 120_000;
const SETTLE = 3000;
const WINDOWS = { before: 10_000, idle: 15_000, unseen: 15_000 };

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

async function watch(stack, name) {
  await pause(SETTLE);
  const t = Date.now();
  await pause(WINDOWS[name]);
  stack.mark({ t, kind: "span", name: `window.${name}`, ms: WINDOWS[name] });
}

const hide = (page) =>
  page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });

function saveRun(dir, text) {
  const [first, ...rest] = text.split("\n");
  const header = { ...JSON.parse(first), loadEnd: os.loadavg()[0] };
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${header.run}.jsonl`);
  fs.writeFileSync(file, [JSON.stringify(header), ...rest].join("\n"), { mode: 0o600 });
  return { file, header };
}

function joinedRead(records) {
  const route = "/v1/threads/:id/submit";
  for (const hub of records.filter((r) => r.src === "hub" && r.name === "request" && r.tags?.route === route).reverse()) {
    const seen = records.find((r) => r.src === "console" && r.trace === hub.trace);
    if (seen) return { route, trace: hub.trace, msg: hub.ids?.msg, console: { ms: seen.ms, bytes: seen.bytes }, hub: { ms: hub.ms, bytes: hub.bytes } };
  }
}

export async function check(stack, { words, messages, queued, recording, save }) {
  const { chromium } = await import("playwright-core");
  const { timelines, turns } = await import("../../dist/debug/timeline.js");
  const system = "/usr/bin/chromium";
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || (fs.existsSync(system) ? system : undefined),
    args: ["--enable-precise-memory-info"],
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const sent = [];
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => {
      if (r.method() === "POST" && new URL(r.url()).pathname.endsWith("/submit")) sent.push(r.headers()["idempotency-key"]);
    });
    await page.goto(stack.pairUrl);
    await page.waitForURL((u) => !u.hash.startsWith("#/pair"), { timeout: WAIT });
    await page.goto(`${stack.console}/#/threads?id=${encodeURIComponent("w1/home")}`);
    const box = page.getByRole("textbox", { name: "Message" });
    const replies = [];
    await stack.idle("w1/home");
    const item = await stack.api("POST", "/v1/work", { kind: "task", title: "debug run", domain: "wolfpack", assignee: "w1" });
    await stack.wolfd("PUT", `/v1/threads/${encodeURIComponent("w1/home")}/focus`, { itemId: item.id });
    if (save) {
      await box.waitFor({ timeout: WAIT });
      await watch(stack, "before");
    }
    for (let i = 1; i <= messages; i++) {
      await stack.idle("w1/home");
      const tag = `reply${i}x`;
      await box.fill(`!say ${words} ${tag}`);
      const from = Date.now();
      await box.press("Enter");
      const seen = await page.evaluate(
        ({ tag, words, limit }) =>
          new Promise((done, fail) => {
            const steps = [];
            const timer = setInterval(() => {
              const shown = Math.max(0, ...[...document.body.innerText.matchAll(new RegExp(`${tag}-(\\d+)`, "g"))].map((m) => Number(m[1])));
              if (shown > (steps.at(-1)?.shown ?? 0)) steps.push({ shown, at: Date.now() });
              if (shown < words) return;
              clearInterval(timer);
              done(steps);
            }, 50);
            setTimeout(() => (clearInterval(timer), fail(new Error(`reply stopped at ${steps.at(-1)?.shown ?? 0} of ${words} words`))), limit);
          }),
        { tag, words, limit: WAIT },
      );
      replies.push({ firstMs: seen[0].at - from, doneMs: seen.at(-1).at - from, steps: seen.length });
    }
    if (queued) {
      await stack.idle("w1/home");
      await box.fill(`!say ${words * 4} queued1x`);
      await box.press("Enter");
      await page.getByText("queued1x-1").first().waitFor({ timeout: WAIT });
      for (let i = 2; i <= queued; i++) {
        await box.fill(`!say ${words} queued${i}x`);
        await box.press("Enter");
      }
      await new Promise((r) => setTimeout(r, 500));
      await page.getByRole("button", { name: "Stop" }).first().click();
      await page.getByText(`queued2x-${words}`).first().waitFor({ timeout: WAIT });
    }
    await stack.idle("w1/home");
    const received = stack.submittedIds();
    const survived = sent.length === messages + queued && sent.every((id) => id && received.includes(id));
    if (!survived) throw new Error(`message id header lost: sent ${sent.join(",")}, the wolf received ${received.join(",") || "none"}`);
    if (errors.length) throw new Error(`page errors: ${errors.join("; ")}`);
    if (save) {
      await watch(stack, "idle");
      await hide(page);
      await watch(stack, "unseen");
    }
    await pause(1500);
    const run = await fetch(`${stack.console}/__debug/run`);
    const text = run.ok ? (await run.text()).trim() : "";
    const [header, ...records] = text ? text.split("\n").map(JSON.parse) : [];
    const read = joinedRead(records);
    if (recording && !read) throw new Error("no submit was recorded by both the console and the hub under one trace");
    if (save) return { ok: true, ...saveRun(save, `${text}\n`), replies, records: records.length };
    const costOf = (src) => Math.round(records.filter((r) => r.src === src && r.name === "recorder.cost").reduce((sum, r) => sum + r.ms, 0) * 10) / 10;
    const recorderMs = { console: costOf("console"), hub: costOf("hub"), wolf: costOf("wolf") };
    const loopMaxMs = Math.max(0, ...records.filter((r) => r.name === "loop.delay.max").map((r) => r.ms));
    return {
      ok: true,
      replies,
      idSurvived: sent.length,
      records: records.length,
      recorderMs,
      loopMaxMs,
      read,
      timelines: timelines(records),
      turns: turns(records),
      header,
    };
  } finally {
    await browser.close();
  }
}
