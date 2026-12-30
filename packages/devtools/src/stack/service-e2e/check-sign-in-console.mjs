import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { forms } from "./check-sign-in.mjs";
import { eventually, freePort, SERVICE_ORIGIN, startStack } from "./stack.mjs";

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const HOST = new URL(SERVICE_ORIGIN).host;
const WAIT = 30_000;

const need = (ok, what) => {
  if (!ok) throw new Error(what);
};

export async function checkSignInConsole({ keep = false } = {}) {
  const { chromium } = await import("playwright-core");
  const s = await startStack({ keys: [], consolePort: await freePort(), service: fileURLToPath(new URL("./fake-sign-in.mjs", import.meta.url)) });
  const results = [];
  const errors = [];
  const seen = [];
  const notes = new Set();
  let browser;
  let page;
  let shots;
  let returned;
  let id;
  let width;

  const see = (what, options) => what.waitFor({ timeout: WAIT, ...options });
  const text = (value) => page.getByText(value).first();
  const button = (name) => page.getByRole("button", { name, exact: true });
  const link = (name) => page.getByRole("link", { name });
  const signInLink = () => link(/^Sign in ↗/);
  const tool = (name) => page.getByRole("group", { name, exact: true });
  const pressed = async (name) => tool(name).locator('[aria-pressed="true"]').textContent({ timeout: WAIT });
  const tokenFile = () => `${s.dir}/wolves/w1/den/connections/tokens/${id}.json`;
  const log = (method) => s.requests().filter((r) => r.method === method);

  async function look() {
    seen.push(
      await page.evaluate(async () => {
        const stored = [];
        for (const { name } of await indexedDB.databases()) {
          const db = await new Promise((done) => (indexedDB.open(name).onsuccess = (e) => done(e.target.result)));
          for (const store of db.objectStoreNames)
            stored.push(await new Promise((done) => (db.transaction(store).objectStore(store).getAll().onsuccess = (e) => done(e.target.result))));
          db.close();
        }
        const values = [...document.querySelectorAll("input, textarea")].map((e) => e.value);
        return JSON.stringify([
          location.href,
          document.body.innerText,
          document.documentElement.outerHTML,
          values,
          { ...localStorage },
          { ...sessionStorage },
          stored,
        ]);
      }),
    );
    if (width !== PHONE.width) return;
    const wide = await page.evaluate(() =>
      [document.scrollingElement, ...document.querySelectorAll("body *")]
        .filter((e) => e.scrollWidth > e.clientWidth + 1)
        .filter((e) => e === document.scrollingElement || ["auto", "scroll"].includes(getComputedStyle(e).overflowX))
        .filter((e) => !["INPUT", "TEXTAREA"].includes(e.tagName))
        .map((e) => `${e.tagName}.${String(e.className).slice(0, 80)} ${e.scrollWidth}>${e.clientWidth}`),
    );
    need(!wide.length, `scrolls sideways at ${width}: ${wide.join("; ")}`);
    need(await page.locator("main button:visible, main input:visible").count(), "no control to measure");
    const small = await page.evaluate(() =>
      [...document.querySelectorAll("main button, main input, main a[href], main summary")]
        .map((e) => ({ name: e.getAttribute("aria-label") ?? e.textContent, box: e.getBoundingClientRect() }))
        .filter(({ box }) => box.width > 0 && (box.width < 43.5 || box.height < 43.5))
        .map(({ name, box }) => `${name} ${Math.round(box.width)}x${Math.round(box.height)}`),
    );
    need(!small.length, `smaller than 44 px at ${width}: ${[...new Set(small)].join("; ")}`);
  }

  const standInForServicePage = (context) =>
    context.route(`${SERVICE_ORIGIN}/**`, async (route) => {
      returned = (await s.service({ browse: route.request().url() })).location;
      await route.fulfill({ contentType: "text/html", body: "<p>Unable to connect</p>" });
    });

  async function open(viewport, storageState) {
    width = viewport.width;
    const context = await browser.newContext({ viewport, storageState, hasTouch: width === PHONE.width });
    context.setDefaultTimeout(WAIT);
    context.on("console", (m) => seen.push(m.text()));
    context.on("weberror", (e) => errors.push(`${width}: ${e.error().message}`));
    await standInForServicePage(context);
    page = await context.newPage();
    return context;
  }

  async function toConnections() {
    await link(/^Settings/)
      .first()
      .click();
    await page.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: "Wolves", exact: true }).click();
    await link(/^w1 on /).click();
    await page.locator('a[href*="connections=list"]').click();
  }

  async function awaitLink(from) {
    const approve = button("Yes, allow it");
    await see(signInLink().or(approve));
    if (await approve.isVisible()) {
      notes.add(`private-network approval asked: ${from}`);
      await look();
      await approve.click();
      await see(signInLink());
    }
  }

  async function follow() {
    returned = undefined;
    const [tab] = await Promise.all([page.context().waitForEvent("page"), signInLink().click()]);
    const address = await eventually(() => returned, "the sign-in link reaches the service");
    await tab.close();
    need(address.startsWith("http://127.0.0.1:47814/"), "the service did not send the browser back to 127.0.0.1:47814");
    return address;
  }

  async function paste(address) {
    await page.getByLabel("Address of that page").fill(address);
    await button("Finish").click();
  }

  async function connected(line) {
    await see(page.getByRole("heading", { name: `${HOST} is connected` }));
    await see(text(line));
    await look();
    await button("Choose what w1 may do").click();
    await see(tool("read_total"));
  }

  async function add() {
    await toConnections();
    await see(text("No services yet"));
    await look();
    await link("Add service").click();
    await link(/^Other service/).click();
    await page.getByLabel("Web address").fill(`${SERVICE_ORIGIN}/mcp`);
    await look();
    await button("With a sign-in").click();
    const approve = button("Yes, allow it");
    await see(approve);
    await see(text("This service is on your own network."));
    await look();
    id = new URLSearchParams(new URL(page.url()).hash.split("?")[1]).get("connections");
    await approve.click();
    await see(signInLink());
    return `private-network warning shown and approved`;
  }

  async function offered() {
    for (const label of ["Sign-in page", "Run by", "Access comes from"]) await see(text(`${label}: ${HOST}`));
    await look();
    return follow();
  }

  async function finish(address) {
    await paste(address);
    await connected("Everything is off.");
    for (const name of ["read_total", "delete_project"]) need((await pressed(name)) === "Off", `${name} is not off`);
    await look();
    return "connected, both tools off";
  }

  async function allowAndCall() {
    await tool("read_total").getByRole("button", { name: "Allow", exact: true }).click();
    await see(text("Allowed."));
    await look();
    const call = async (name) => {
      const said = await s.turn("w1/home", [
        ["service_tools", { service: id, tool: name }],
        ["service_call", { service: id, tool: name, args: {} }],
      ]);
      return (said.split("[step 2] ")[1] ?? "").trim();
    };
    const before = log("tools/call").length;
    const allowed = await call("read_total");
    need(allowed.includes("order total: 4271"), `the allowed tool answered: ${allowed.slice(0, 200)}`);
    const off = await call("delete_project");
    need(/not switched on/.test(off), `the off tool answered: ${off.slice(0, 200)}`);
    need(log("tools/call").length === before + 1, "the service did not take exactly one call");
    return "read_total returned 4271; delete_project refused, not switched on";
  }

  async function signInAgain(from, name = "Sign in again") {
    await button(name).click();
    await awaitLink(from);
  }

  const storedToken = () => JSON.parse(fs.readFileSync(tokenFile(), "utf8")).tokens.accessToken;

  async function pasteAgain(address, line = "Your earlier choices were kept.") {
    const before = fs.existsSync(tokenFile()) ? storedToken() : undefined;
    await paste(address);
    await connected(line);
    need(storedToken() !== before, "no new token was stored");
  }

  async function keptChoice() {
    need((await pressed("read_total")) === "Allow" && (await pressed("delete_project")) === "Off", "the tool choice changed");
  }

  async function wrongAddress() {
    await signInAgain("Sign in again while connected");
    const address = await follow();
    const before = log("oauth/token").length;
    await paste("https://example.com/");
    await see(text("That is not the address the sign-in ends on."));
    await look();
    await paste("http://127.0.0.1:47814/elsewhere?code=no&state=no");
    await see(text("Paste the address again"));
    await see(text("The old sign-in is still in use."));
    await see(signInLink());
    await look();
    need(log("oauth/token").length === before, "a wrong address reached the token endpoint");
    await pasteAgain(address);
    await keptChoice();
    return "both wrong addresses showed a message; the same attempt finished; choice kept";
  }

  async function reload() {
    await signInAgain("Sign in again while connected");
    await page.reload();
    await see(signInLink());
    await look();
    await paste(await follow());
    await connected("Your earlier choices were kept.");
    await keptChoice();
    return "the link was still there after a reload; finished; choice kept";
  }

  function pauseWolf() {
    const pid = fs.readdirSync("/proc").find((p) => {
      try {
        const args = fs.readFileSync(`/proc/${p}/cmdline`, "utf8").split("\0");
        return args.some((a) => a.endsWith("scripted-wolfd.mjs")) && args.includes(`${s.dir}/wolves/w1/wolf.yaml`);
      } catch {
        return false;
      }
    });
    need(pid, "no w1 wolfd process found");
    process.kill(Number(pid), "SIGSTOP");
    return () => process.kill(Number(pid), "SIGCONT");
  }

  async function signOut() {
    need(fs.existsSync(tokenFile()), "no token file before sign-out");
    const revoked = log("oauth/revoke").length;
    const resume = pauseWolf();
    const waiting = text("Signed out here. Waiting for w1 to delete its copy.");
    try {
      await button("Sign out").click();
      await button(`Confirm: sign out of ${HOST}`).click();
      await see(waiting);
      await look();
    } finally {
      resume();
    }
    await see(waiting, { state: "hidden" });
    await see(button("Sign in"));
    await look();
    need(!fs.existsSync(tokenFile()), "the token file is still there");
    const sent = log("oauth/revoke").slice(revoked);
    need(sent.filter((r) => r.ok).length === 2, `the service saw ${sent.length} revocations`);
    return "waiting text shown (wolf paused), settled without a reload; token file gone; 2 revocations";
  }

  async function signInAndDisconnect() {
    await signInAgain("Sign in after sign-out", "Sign in");
    await pasteAgain(await follow(), "Everything is off.");
    return disconnect();
  }

  async function disconnect() {
    need(fs.existsSync(tokenFile()), "no token file to delete");
    await button("Disconnect").click();
    await button(`Confirm: disconnect ${HOST}`).click();
    await see(text("No services yet"));
    await look();
    await eventually(() => !fs.existsSync(tokenFile()), "the wolf deletes the token file");
    return "service left the list; token file gone";
  }

  async function step(name, title, run) {
    const at = `${width} ${name}. ${title}`;
    try {
      const evidence = await run();
      need(!errors.length, `uncaught page error: ${errors.join("; ")}`);
      results.push({ at, ok: true, evidence });
    } catch (e) {
      shots ??= fs.mkdtempSync(path.join(os.tmpdir(), "svc-e2e-shots-"));
      const shot = `${shots}/${width}-${name}.png`;
      const saved = await page.screenshot({ path: shot, fullPage: true }).then(
        () => shot,
        () => "none",
      );
      results.push({ at, ok: false, evidence: `${e.message.slice(0, 600)}\n     screenshot: ${saved}` });
    }
    console.log(`${results.at(-1).ok ? "PASS" : "FAIL"} ${at}: ${results.at(-1).evidence}`);
  }

  let address;
  const main = async () => {
    await step("1", "add a service with a sign-in", add);
    await step("2", "the link and hosts show; the service sends the browser back", async () => {
      address = await offered();
      return `hosts ${HOST}; back at 127.0.0.1:47814`;
    });
    await step("3", "paste, finish, connected, all off", () => finish(address));
    await step("4", "allow one tool; the wolf calls it", allowAndCall);
  };

  try {
    browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
    const desktop = await open(DESKTOP);
    await page.goto(s.pairUrl);
    await page.waitForURL((u) => !u.hash.startsWith("#/pair"), { timeout: 120_000 });
    await main();
    await step("5", "a wrong address keeps the attempt; the choice is kept", wrongAddress);
    await step("6", "reload in the middle of a sign-in", reload);
    await step("7", "sign out", signOut);
    await step("8", "sign in again, then disconnect", signInAndDisconnect);
    const state = await desktop.storageState();
    await desktop.close();
    await open(PHONE, state);
    await page.goto(s.console);
    await main();
    await step("8", "disconnect", disconnect);
    await step("x", "both widths: no token or code in the page, its storage or the browser console", async () => {
      const secrets = await s.service({ read: true });
      need(secrets.codes.length && secrets.access.length && secrets.refresh.length, "nothing to search for");
      const all = seen.join("\n");
      const found = Object.entries(secrets).flatMap(([kind, values]) =>
        values.some((v) => Object.values(forms(v)).some((f) => all.includes(f))) ? [kind] : [],
      );
      need(!found.length, `found: ${found.join(", ")}`);
      return `${Object.entries(secrets)
        .map(([kind, values]) => `${values.length} ${kind}`)
        .join(", ")} searched in ${seen.length} snapshots and messages; 0 hits`;
    });
  } finally {
    await browser?.close().catch(() => {});
    await s.stop({ keep });
    if (keep) console.log(`folder kept: ${s.dir}`);
  }
  for (const note of notes) console.log(`note: ${note}`);
  console.log(`\n${results.map((r) => `${r.at.split(". ")[0]} ${r.ok ? "pass" : "FAIL"}`).join(", ")}`);
  return results.length && results.every((r) => r.ok) ? 0 : 1;
}
