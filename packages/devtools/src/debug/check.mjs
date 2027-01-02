import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { hide } from "./conditions/background-window.mjs";
import { compareView } from "./compare.mjs";
import { assertThrowaway } from "./throwaway.mjs";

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

async function waitForReply({ page, stack }, { tag, words, limit, tolerant, waitMs }) {
  let over = false;
  const shown = page.evaluate(
    ({ tag, words, limit }) =>
      new Promise((done, fail) => {
        const steps = [];
        window.wpStop = false;
        const timer = setInterval(() => {
          const shown = Math.max(0, ...[...document.body.innerText.matchAll(new RegExp(`${tag}-(\\d+)`, "g"))].map((m) => Number(m[1])));
          if (shown > (steps.at(-1)?.shown ?? 0)) steps.push({ shown, at: Date.now() });
          if (shown !== words && !window.wpStop) return;
          clearInterval(timer);
          done({ steps, shown, at: Date.now() });
        }, 50);
        setTimeout(() => (clearInterval(timer), fail(new Error(`reply stopped at ${steps.at(-1)?.shown ?? 0} of ${words} words`))), limit);
      }),
    { tag, words, limit },
  );
  const recorded = async () => {
    while (!over) {
      const { busy, messages } = await stack.thread("w1/home");
      if (!busy && messages.some((m) => m.role === "assistant" && m.text.includes(`${tag}-${words}`))) break;
      await pause(500);
    }
    const until = Date.now() + waitMs;
    while (!over && Date.now() < until) await pause(500);
    if (!over) await page.evaluate(() => (window.wpStop = true));
  };
  if (tolerant) recorded().catch(() => {});
  return shown.finally(() => (over = true));
}

function saveRun(dir, text, applied) {
  const [first, ...rest] = text.split("\n");
  const parsed = JSON.parse(first);
  const header = { ...parsed, conditions: [...parsed.conditions, ...applied], loadEnd: os.loadavg()[0] };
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

export async function check(stack, { words, messages, queued, recording, save, faults = [], tokensPerSecond, waitMs = 8000, tmpDir, onBrowser }) {
  if (faults.length) assertThrowaway(stack);
  const { chromium } = await import("playwright-core");
  const { timelines, turns } = await import("../../../debug/dist/index.js");
  const system = "/usr/bin/chromium";
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || (fs.existsSync(system) ? system : undefined),
    args: ["--enable-precise-memory-info"],
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
    env: { ...process.env, TMPDIR: tmpDir },
  });
  onBrowser(() => browser.close());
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
    const tolerant = faults.some((f) => f.mayHideText);
    const limit = Math.max(WAIT, (words * 200 * 40) / Math.max(40, tokensPerSecond)) + waitMs;
    const on = async (moment, more = {}) => {
      for (const fault of faults) await fault[moment]?.({ page, stack, ...more });
    };
    await stack.idle("w1/home");
    const item = await stack.api("POST", "/v1/work", { kind: "task", title: "debug run", domain: "wolfpack", assignee: "w1" });
    await stack.wolfd("PUT", `/v1/threads/${encodeURIComponent("w1/home")}/focus`, { itemId: item.id });
    await box.waitFor({ timeout: WAIT });
    await on("start");
    const tags = [];
    let streamed = false;
    if (save) {
      await watch(stack, "before");
    }
    for (let i = 1; i <= messages; i++) {
      await stack.idle("w1/home");
      const tag = `reply${i}x`;
      tags.push(tag);
      await box.fill(`!say ${words} ${tag}`);
      const from = Date.now();
      await box.press("Enter");
      const reply = waitForReply({ page, stack }, { tag, words, limit, tolerant, waitMs });
      reply.catch(() => {});
      if (!streamed && faults.some((f) => f.streaming)) {
        streamed = true;
        await page.getByText(`${tag}-1`).first().waitFor({ timeout: limit });
        await on("streaming");
      }
      const end = await reply;
      await on("replied", { tag, full: end.shown === words ? end.at : undefined });
      replies.push({
        firstMs: end.steps[0] && end.steps[0].at - from,
        doneMs: end.shown === words ? end.at - from : null,
        steps: end.steps.length,
      });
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
      await waitForReply({ page, stack }, { tag: "queued2x", words, limit, tolerant, waitMs });
      tags.push(...Array.from({ length: queued }, (_, i) => `queued${i + 1}x`));
    }
    await stack.idle("w1/home");
    stack.endEventFaults();
    await on("end");
    const view = await compareView({ page, stack }, { tags, patient: tolerant });
    const notApplied = faults.flatMap((f) => (f.applied() ? [{ name: f.name, why: f.applied() }] : []));
    const applied = faults.filter((f) => !f.applied()).map((f) => f.name);
    for (const { name, why } of notApplied) console.error(`condition ${name} was not applied: ${why}`);
    const received = stack.submittedIds();
    const survived = sent.length === messages + queued && sent.every((id) => id && received.includes(id));
    if (!survived) throw new Error(`message id header lost: sent ${sent.join(",")}, the wolf received ${received.join(",") || "none"}`);
    if (errors.length && !tolerant) throw new Error(`page errors: ${errors.join("; ")}`);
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
    const result = { ok: true, conditions: { applied, notApplied }, view, ...(errors.length ? { pageErrors: errors.length } : {}), replies };
    if (save) return { ...result, ...saveRun(save, `${text}\n`, applied), records: records.length };
    const costOf = (src) => Math.round(records.filter((r) => r.src === src && r.name === "recorder.cost").reduce((sum, r) => sum + r.ms, 0) * 10) / 10;
    const recorderMs = { console: costOf("console"), hub: costOf("hub"), wolf: costOf("wolf") };
    const loopMaxMs = Math.max(0, ...records.filter((r) => r.name === "loop.delay.max").map((r) => r.ms));
    return {
      ...result,
      idSurvived: sent.length,
      records: records.length,
      recorderMs,
      loopMaxMs,
      read,
      timelines: timelines(records),
      turns: turns(records),
      header: header && { ...header, conditions: [...header.conditions, ...applied] },
    };
  } finally {
    await browser.close();
  }
}
