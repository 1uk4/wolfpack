/** POST /v1/stt/token (work-wolfpack-hFF3UeH, decision 0092): a token when the Deepgram key is set, a typed not_configured refusal when it is not. */
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTokenStore } from "../services/auth/auth.js";
import { createHubServer, type HubServer } from "../server.js";
import { createStt } from "./stt.js";
import { seedTokens } from "../testing/tokens.js";

let dir = "";
let hub: HubServer | undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "hubd-stt-"));
  seedTokens(dir, ["hA"]);
});
afterEach(async () => {
  await hub?.close();
  rmSync(dir, { recursive: true, force: true });
});

function device() {
  const s = createTokenStore(dir);
  return s.redeem(s.mintPairingCode({ kind: "console" }).code, "dev", "console").token;
}
const post = (token: string) => fetch(hub!.url + "/v1/stt/token", { method: "POST", headers: { Authorization: `Bearer ${token}` } });

describe("stt token route", () => {
  it("mints a vendor token with the stored key when the key is set", async () => {
    const keyFile = join(dir, "keys.env");
    writeFileSync(keyFile, "DEEPGRAM_API_KEY=dg-secret\n", { mode: 0o600 });
    const seen: { auth: string; url: string }[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      seen.push({ url, auth: (init.headers as Record<string, string>).Authorization! });
      return new Response(JSON.stringify({ access_token: "short-lived" }), { status: 200 });
    }) as unknown as typeof fetch;
    hub = await createHubServer({ dataDir: dir, port: 0, authPollMs: 30, stt: { keyFile, env: {}, fetch: fakeFetch } });
    const r = await post(device());
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ token: "short-lived" });
    expect(seen).toEqual([{ url: "https://api.deepgram.com/v1/auth/grant", auth: "Token dg-secret" }]);
  });

  it("refuses with 409 use_off, naming the use, when dictation is switched off for the Deepgram key (live, no restart)", async () => {
    const keyFile = join(dir, "keys.env");
    writeFileSync(keyFile, "DEEPGRAM_API_KEY=dg-secret\n", { mode: 0o600 });
    let calls = 0;
    const fakeFetch = (async () => {
      calls++;
      return new Response(JSON.stringify({ access_token: "t" }), { status: 200 });
    }) as unknown as typeof fetch;
    hub = await createHubServer({ dataDir: dir, port: 0, authPollMs: 30, stt: { keyFile, env: {}, fetch: fakeFetch } });
    const token = device();
    writeFileSync(join(dir, "keys.uses.json"), JSON.stringify({ deepgram: { dictation: false } }));
    const r = await post(token);
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({
      error: { code: "use_off", message: "Dictation is off for the Deepgram key. Turn it on in Settings → Connections." },
    });
    expect(calls).toBe(0);
    writeFileSync(join(dir, "keys.uses.json"), JSON.stringify({ deepgram: { dictation: true } }));
    expect((await post(token)).status).toBe(200);
  });

  it("refuses with 409 not_configured when no key is set, without calling the vendor", async () => {
    let called = false;
    const fakeFetch = (async () => {
      called = true;
      return new Response("{}");
    }) as unknown as typeof fetch;
    hub = await createHubServer({ dataDir: dir, port: 0, authPollMs: 30, stt: { keyFile: join(dir, "none.env"), env: {}, fetch: fakeFetch } });
    const r = await post(device());
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ error: { code: "not_configured" } });
    expect(called).toBe(false);
  });
});

// The mint itself (createStt) with an injected clock and fetch: key sources, caching, and how many vendor calls are made.
describe("stt mint", () => {
  const grantOk = (token = "tok") => new Response(JSON.stringify({ access_token: token }), { status: 200 });
  function harness(keyFile: string, env: Record<string, string | undefined> = {}) {
    const calls: string[] = [];
    let clock = 1_000_000;
    let next: () => Promise<Response> = async () => grantOk();
    const fetchFn = (async (_url: string, init: RequestInit) => {
      calls.push((init.headers as Record<string, string>).Authorization!);
      return next();
    }) as unknown as typeof fetch;
    const warnings: string[] = [];
    const stt = createStt({ keyFile, env, fetch: fetchFn, now: () => clock, warn: (m) => warnings.push(m) });
    return { stt, calls, warnings, advance: (ms: number) => (clock += ms), respond: (f: () => Promise<Response>) => (next = f) };
  }
  const keyFile = (mode: number, body = "DEEPGRAM_API_KEY=dg-secret\n") => {
    const f = join(dir, `keys-${mode.toString(8)}.env`);
    writeFileSync(f, body);
    chmodSync(f, mode);
    return f;
  };

  it("answers engine_error when the vendor refuses or does not answer", async () => {
    const h = harness(keyFile(0o600));
    h.respond(async () => new Response("no", { status: 500 }));
    await expect(h.stt.mint()).rejects.toMatchObject({ code: "engine_error" });
    h.respond(async () => {
      throw new Error("timeout");
    });
    await expect(h.stt.mint()).rejects.toMatchObject({ code: "engine_error" });
  });

  it("rejects a world-readable key file with a warning and accepts a group-readable one", async () => {
    const bad = harness(keyFile(0o644));
    await expect(bad.stt.mint()).rejects.toMatchObject({ code: "not_configured" });
    expect(bad.warnings).toHaveLength(1);
    expect(bad.warnings[0]).not.toContain("dg-secret");
    const good = harness(keyFile(0o640));
    expect(await good.stt.mint()).toEqual({ token: "tok" });
    expect(good.calls).toEqual(["Token dg-secret"]);
  });

  it("falls back to the environment key, unless WOLFPACK_IGNORE_ENV_KEYS is 1", async () => {
    const missing = join(dir, "none.env");
    const h = harness(missing, { DEEPGRAM_API_KEY: "dg-env" });
    await h.stt.mint();
    expect(h.calls).toEqual(["Token dg-env"]);
    const ignored = harness(missing, { DEEPGRAM_API_KEY: "dg-env", WOLFPACK_IGNORE_ENV_KEYS: "1" });
    await expect(ignored.stt.mint()).rejects.toMatchObject({ code: "not_configured" });
  });

  it("uses a key added after a not_configured answer on the next call", async () => {
    const f = join(dir, "late.env");
    const h = harness(f);
    await expect(h.stt.mint()).rejects.toMatchObject({ code: "not_configured" });
    writeFileSync(f, "DEEPGRAM_API_KEY=dg-late\n", { mode: 0o600 });
    await h.stt.mint();
    expect(h.calls).toEqual(["Token dg-late"]);
  });

  it("drops the cached key when the vendor answers 401, so a rotated key recovers", async () => {
    const f = keyFile(0o600, "DEEPGRAM_API_KEY=dg-old\n");
    const h = harness(f);
    h.respond(async () => new Response("no", { status: 401 }));
    await expect(h.stt.mint()).rejects.toMatchObject({ code: "engine_error" });
    writeFileSync(f, "DEEPGRAM_API_KEY=dg-new\n");
    h.respond(async () => grantOk());
    await h.stt.mint();
    expect(h.calls).toEqual(["Token dg-old", "Token dg-new"]);
  });

  it("makes one vendor call for two concurrent mints", async () => {
    const h = harness(keyFile(0o600));
    const [a, b] = await Promise.all([h.stt.mint(), h.stt.mint()]);
    expect(a).toEqual(b);
    expect(h.calls).toHaveLength(1);
  });

  it("reuses a minted token until half its 300 s TTL has passed, then mints again", async () => {
    const h = harness(keyFile(0o600));
    await h.stt.mint();
    h.advance(149_000);
    await h.stt.mint();
    expect(h.calls).toHaveLength(1);
    h.advance(2_000);
    await h.stt.mint();
    expect(h.calls).toHaveLength(2);
  });
});
