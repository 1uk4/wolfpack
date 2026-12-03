/** POST /v1/stt/token (work-wolfpack-hFF3UeH, decision 0092): a token when the Deepgram key is set, a typed not_configured refusal when it is not. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTokenStore } from "./auth.js";
import { createHubServer, type HubServer } from "./server.js";
import { seedTokens } from "./testing/tokens.js";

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

  it("refuses with 409 not_configured when no key is set, without calling the vendor", async () => {
    let called = false;
    const fakeFetch = (async () => {
      called = true;
      return new Response("{}");
    }) as unknown as typeof fetch;
    hub = await createHubServer({ dataDir: dir, port: 0, authPollMs: 30, stt: { keyFile: join(dir, "none.env"), env: {}, fetch: fakeFetch } });
    const r = await post(device());
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ code: "not_configured", retryable: false });
    expect(called).toBe(false);
  });
});
