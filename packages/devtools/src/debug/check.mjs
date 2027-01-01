import fs from "node:fs";

const WAIT = 120_000;

export async function check(stack, { words, messages }) {
  const { chromium } = await import("playwright-core");
  const system = "/usr/bin/chromium";
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || (fs.existsSync(system) ? system : undefined) });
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
    await stack.idle("w1/home");
    const received = stack.submittedIds();
    const survived = sent.length === messages && sent.every((id) => id && received.includes(id));
    if (!survived) throw new Error(`message id header lost: sent ${sent.join(",")}, the wolf received ${received.join(",") || "none"}`);
    if (errors.length) throw new Error(`page errors: ${errors.join("; ")}`);
    await new Promise((r) => setTimeout(r, 1500));
    const run = await fetch(`${stack.console}/__debug/run`);
    const [header, ...records] = run.ok ? (await run.text()).trim().split("\n").map(JSON.parse) : [];
    const cost = records.filter((r) => r.name === "recorder.cost").reduce((sum, r) => sum + r.ms, 0);
    return { ok: true, replies, idSurvived: sent.length, records: records.length, recorderMs: Math.round(cost * 10) / 10, header };
  } finally {
    await browser.close();
  }
}
