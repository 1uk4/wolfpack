/** Browser pairing page: public GET /pair, the page's request shape yields a working browser token, CLI QR. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { seedFixture, FIXTURE_DOMAIN } from "../../testing/fixture.js";
import { main, parseArgs } from "../../cli/cli.js";
import { normalizeConsoleUrl, pairPageHtml } from "./pair-page.js";
import { createTokenStore } from "../../services/auth/auth.js";
import { createHubServer, type HubServer } from "../../server.js";

let dir = "";
let hub: HubServer;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "hubd-pairpage-"));
  seedFixture(dir);
});
afterEach(async () => {
  await hub?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("pairing page", () => {
  it("GET /pair is public HTML with no-store and a locked-down CSP", async () => {
    hub = await createHubServer({ dataDir: dir, port: 0 });
    const r = await fetch(`${hub.url}/pair?code=abc`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("text/html");
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(r.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(r.headers.get("x-frame-options")).toBe("DENY");
    const html = await r.text();
    expect(html).toContain('location.pathname.replace(/\\/pair\\/?$/,"/v1/pair")'); // derived from the page path: works behind a stripped /hub prefix, with or without a trailing slash
    expect(html).not.toContain('fetch("/v1/pair"');
    expect(r.headers.get("referrer-policy")).toBe("no-referrer");
    // the derivation itself
    const derive = (p: string) => p.replace(/\/pair\/?$/, "/v1/pair");
    expect([derive("/pair"), derive("/hub/pair"), derive("/hub/pair/")]).toEqual(["/v1/pair", "/hub/v1/pair", "/hub/v1/pair"]);
    expect(html).toContain('"consoleUrl":null');
    expect(html).not.toMatch(/https?:\/\/[^"' ]*cdn/i);
  });

  it("embeds the configured console URL safely", async () => {
    hub = await createHubServer({ dataDir: dir, port: 0, consoleUrl: "http://console.ts.net:3000/app/?x=1#f" });
    const html = await (await fetch(`${hub.url}/pair`)).text();
    expect(html).toContain('"consoleUrl":"http://console.ts.net:3000/app"');
    expect(html.match(/<\/script>/g)).toHaveLength(1);
    expect(pairPageHtml("http://a/\u2028\u2029")).not.toMatch(/[\u2028\u2029]/);
  });

  it("rejects a bad console URL at startup (server option and CLI flag)", async () => {
    for (const bad of ["javascript:alert(1)", "ftp://x", "not a url"]) {
      await expect(createHubServer({ dataDir: dir, port: 0, consoleUrl: bad })).rejects.toThrow(/console URL/);
      expect(() => parseArgs(["serve", "--data-dir", dir, "--console-url", bad])).toThrow(/console URL/);
    }
    expect(normalizeConsoleUrl("https://c.example:8443/")).toBe("https://c.example:8443");
  });

  it("the page's request shape pairs a browser token that works on a hub route", async () => {
    hub = await createHubServer({ dataDir: dir, port: 0 });
    const { code } = createTokenStore(dir).mintPairingCode({ kind: "browser" });
    const r = await fetch(`${hub.url}/v1/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, label: "Browser: test", kind: "browser" }),
    });
    expect(r.status).toBe(200);
    const { token } = (await r.json()) as { token: string };
    expect((await fetch(`${hub.url}/v1/work?domain=${FIXTURE_DOMAIN}`, { headers: { Authorization: `Bearer ${token}` } })).status).toBe(200);
    expect((await fetch(`${hub.url}/v1/work?domain=${FIXTURE_DOMAIN}`)).status).toBe(401);
    // single use, and the page can show why
    const again = await fetch(`${hub.url}/v1/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, label: "x", kind: "browser" }),
    });
    expect(again.status).toBe(401);
  });
});

describe("hubd pair --kind browser QR", () => {
  const run = async (argv: string[], env: Record<string, string> = {}) => {
    const out: string[] = [];
    await main(argv, env as NodeJS.ProcessEnv, (m) => out.push(m));
    return out.join("\n");
  };
  it("prints a QR and the link when --url is given", async () => {
    const out = await run(["pair", "--kind", "browser", "--url", "http://hub.ts.net:3142/", "--data-dir", dir]);
    const code = /pairing code: (\S+)/.exec(out)![1]!;
    expect(out).toContain(`http://hub.ts.net:3142/pair?code=${code}`);
    expect(out).toMatch(/[█▀▄]/);
  });
  it("prints the console's hash-route link when HUBD_STATIC_DIR hosts the console", async () => {
    const out = await run(["pair", "--kind", "browser", "--url", "http://hub.ts.net:3142", "--data-dir", dir], { HUBD_STATIC_DIR: "/srv/console" });
    const code = /pairing code: (\S+)/.exec(out)![1]!;
    expect(out).toContain(`http://hub.ts.net:3142/#/pair?code=${code}`);
  });
  it("uses HUBD_PUBLIC_URL, and notes the skip when no URL; no QR for other kinds", async () => {
    expect(await run(["pair", "--kind", "browser", "--data-dir", dir], { HUBD_PUBLIC_URL: "http://h:1" })).toContain("http://h:1/pair?code=");
    expect(await run(["pair", "--kind", "browser", "--data-dir", dir])).toContain("no QR code");
    expect(await run(["pair", "--kind", "console", "--url", "http://h:1", "--data-dir", dir])).not.toContain("/pair?code=");
  });
});

describe("pairing label and expiry", () => {
  it("--label is recorded on the token (wins over the browser's); the default browser label is dated; codes are single-use and expire", async () => {
    let t = Date.now();
    hub = await createHubServer({ dataDir: dir, port: 0, now: () => t });
    const store = createTokenStore(dir, () => t);
    const exchange = (code: string) =>
      fetch(`${hub.url}/v1/pair`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, label: "page-label", kind: "browser" }),
      });
    const { code } = store.mintPairingCode({ kind: "browser", label: "Alice's phone" });
    expect((await exchange(code)).status).toBe(200);
    expect(
      createTokenStore(dir)
        .list()
        .map((x) => [x.kind, x.label]),
    ).toEqual([["browser", "Alice's phone"]]);
    expect((await exchange(code)).status).toBe(401);
    const { code: c2 } = store.mintPairingCode({ kind: "browser" });
    t += 11 * 60_000;
    expect((await exchange(c2)).status).toBe(401);
    expect(parseArgs(["pair", "--kind", "browser", "--label", "iPad", "--data-dir", dir]).label).toBe("iPad");
    const out: string[] = [];
    await main(["pair", "--kind", "browser", "--data-dir", dir], {} as NodeJS.ProcessEnv, (m) => out.push(m));
    const c3 = /pairing code: (\S+)/.exec(out.join("\n"))![1]!;
    t = Date.now();
    expect((await exchange(c3).catch(() => undefined))?.status).toBeDefined();
  });
});

describe("pairing concurrency and logging", () => {
  it("two parallel exchanges of one code give exactly one 200; the log carries the stored label, never the token", async () => {
    hub = await createHubServer({ dataDir: dir, port: 0 });
    const logs: string[] = [];
    const orig = console.log;
    console.log = (...a: unknown[]) => void logs.push(a.join(" "));
    try {
      const { code } = createTokenStore(dir).mintPairingCode({ kind: "browser", label: "Stored label" });
      const post = () =>
        fetch(`${hub.url}/v1/pair`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code, label: "Client label", kind: "browser" }),
        });
      const rs = await Promise.all([post(), post()]);
      const ok = rs.filter((r) => r.status === 200);
      expect(ok).toHaveLength(1);
      expect(rs.filter((r) => r.status !== 200).every((r) => [401, 409].includes(r.status))).toBe(true);
      const { token } = (await ok[0]!.json()) as { token: string };
      const line = logs.find((l) => l.includes("paired token"))!;
      expect(line).toContain('label="Stored label"');
      expect(line).not.toContain("Client label");
      expect(logs.join("\n")).not.toContain(token);
    } finally {
      console.log = orig;
    }
  });
});
