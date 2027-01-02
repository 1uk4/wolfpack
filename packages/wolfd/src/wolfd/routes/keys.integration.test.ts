/** Local key routes through a real WolfServer: check with the provider, save at 0600, apply to the process env the engine reads, never echo a key. */
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ScriptedEngine } from "../testing/scripted-engine.js";
import { WolfServer } from "../server.js";

const GOOD = "sk-ant-" + "g".repeat(40);
const BAD = "sk-ant-" + "b".repeat(40);
const servers: WolfServer[] = [];
const dirs: string[] = [];
let saved: string | undefined;
beforeEach(() => {
  saved = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
});
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  if (saved === undefined) delete process.env.ANTHROPIC_API_KEY;
  else process.env.ANTHROPIC_API_KEY = saved;
});

async function boot(withKeys = true): Promise<{ url: string; file: string }> {
  const root = mkdtempSync(join(tmpdir(), "keys-route-"));
  dirs.push(root);
  const file = join(root, "home", ".env");
  const server = new WolfServer({
    name: "w",
    conversation: new ScriptedEngine(),
    den: join(root, "den"),
    tierProviders: { main: "anthropic" },
    env: withKeys ? { WOLFPACK_LOCAL_KEYS_FILE: file } : {},
    keysFetch: async (_url, init) =>
      new Response("{}", {
        status: init?.headers?.["x-api-key"] === GOOD ? 200 : 401,
      }),
  });
  servers.push(server);
  await server.attach();
  return { url: await server.listen(), file };
}

const put = (url: string, key: string, headers: Record<string, string> = { "Content-Type": "application/json" }) =>
  fetch(`${url}/v1/keys/anthropic`, {
    method: "PUT",
    headers,
    body: JSON.stringify({ key }),
  });

describe("local key routes", () => {
  it("lists slots without a value, refuses a rejected key, and saves a valid one at 0600 for the next turn", async () => {
    const { url, file } = await boot();
    const list = await (await fetch(`${url}/v1/keys`)).json();
    expect(list.local).toBe(true);
    expect(list.keys.find((k: { slot: string }) => k.slot === "anthropic")).toMatchObject({ set: false, source: "none", needed: true });

    const bad = await put(url, BAD);
    const badText = await bad.text();
    expect(JSON.parse(badText)).toMatchObject({ ok: false, kind: "rejected" });
    expect(badText).not.toContain(BAD);
    expect(() => statSync(file)).toThrow();
    expect(process.env.ANTHROPIC_API_KEY).toBeUndefined();

    const ok = await put(url, ` ${GOOD} `);
    const okText = await ok.text();
    expect(JSON.parse(okText)).toEqual({
      ok: true,
      slot: "anthropic",
      set: true,
    });
    expect(okText).not.toContain(GOOD);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(join(file, "..")).mode & 0o777).toBe(0o700);
    expect(readFileSync(file, "utf8")).toBe(`ANTHROPIC_API_KEY=${GOOD}\n`);
    expect(process.env.ANTHROPIC_API_KEY).toBe(GOOD);
    const after = await (await fetch(`${url}/v1/keys`)).text();
    expect(after).not.toContain(GOOD);
    expect(JSON.parse(after).keys[0]).toMatchObject({
      set: true,
      source: "file",
    });
  });

  it("deletes a file key and says an env key cannot be removed", async () => {
    const { url, file } = await boot();
    await put(url, GOOD);
    const del = await fetch(`${url}/v1/keys/anthropic`, { method: "DELETE" });
    expect(await del.json()).toEqual({
      ok: true,
      slot: "anthropic",
      set: false,
    });
    expect(readFileSync(file, "utf8")).toBe("");
    expect(process.env.ANTHROPIC_API_KEY).toBeUndefined();
    process.env.ANTHROPIC_API_KEY = "from-env";
    const env = await (await fetch(`${url}/v1/keys/anthropic`, { method: "DELETE" })).json();
    expect(env).toMatchObject({ ok: false, kind: "env" });
    expect(process.env.ANTHROPIC_API_KEY).toBe("from-env");
  });

  it("rejects a foreign Origin, a non-JSON body, an unknown slot and a bad body", async () => {
    const { url, file } = await boot();
    const json = { "Content-Type": "application/json" };
    expect((await put(url, GOOD, { ...json, Origin: "https://evil.example" })).status).toBe(403);
    expect((await put(url, GOOD, { ...json, Origin: "http://localhost:3000" })).status).toBe(403);
    expect((await put(url, GOOD, { ...json, Origin: url })).status).toBe(200);
    expect((await put(url, GOOD, { "Content-Type": "text/plain" })).status).toBe(400);
    expect(
      (
        await fetch(`${url}/v1/keys/nope`, {
          method: "PUT",
          headers: json,
          body: JSON.stringify({ key: GOOD }),
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await fetch(`${url}/v1/keys/anthropic`, {
          method: "PUT",
          headers: json,
          body: "{}",
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await fetch(`${url}/v1/keys/anthropic`, {
          method: "DELETE",
          headers: { Origin: "https://evil.example" },
        })
      ).status,
    ).toBe(403);
    expect(readFileSync(file, "utf8")).toBe(`ANTHROPIC_API_KEY=${GOOD}\n`);
  });

  it("stores Use-for ticks alone or with a key, keeps each across the other, and delete clears both", async () => {
    const { url, file } = await boot();
    const putBody = (b: unknown) =>
      fetch(`${url}/v1/keys/anthropic`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) });
    const row = async () => (await (await fetch(`${url}/v1/keys`)).json()).keys.find((k: { slot: string }) => k.slot === "anthropic");
    expect(await (await putBody({ uses: { chat: false } })).json()).toMatchObject({ ok: true, set: false });
    expect((await row()).uses).toEqual({ chat: false });
    expect(statSync(join(file, "..", "keys.uses.json")).mode & 0o777).toBe(0o600);
    await putBody({ key: GOOD });
    expect(await row()).toMatchObject({ set: true, uses: { chat: false } });
    await putBody({ uses: { memory: false } });
    expect(await row()).toMatchObject({ set: true, uses: { chat: false, memory: false } });
    expect((await putBody({ uses: { dictation: false } })).status).toBe(400);
    await fetch(`${url}/v1/keys/anthropic`, { method: "DELETE" });
    expect((await row()).uses).toEqual({});
  });

  it("refuses a chat turn with the named message while Chat is off for the key, and runs again when switched on", async () => {
    const { url } = await boot();
    const put = (b: unknown) => fetch(`${url}/v1/keys/anthropic`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) });
    const submit = () =>
      fetch(`${url}/v1/threads/${encodeURIComponent("w/home")}/submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ input: "hello", whenBusy: "followUp" }),
      });
    await put({ uses: { chat: false } });
    const off = await submit();
    expect(off.status).toBe(409);
    expect(await off.json()).toMatchObject({ error: { code: "use_off", message: "Chat is off for the Anthropic key. Turn it on in Settings → Connections." } });
    await put({ uses: { chat: true } });
    expect((await submit()).status).toBe(200);
  });

  it("does not serve the routes without WOLFPACK_LOCAL_KEYS_FILE", async () => {
    const { url } = await boot(false);
    expect((await fetch(`${url}/v1/keys`)).status).toBe(404);
  });
});

describe("local key routes: loopback Host only", () => {
  it("refuses every route under a foreign Host header (DNS rebinding)", async () => {
    const { url } = await boot();
    const { request } = await import("node:http");
    const call = (method: string, path: string) =>
      new Promise<number>((resolve, reject) => {
        const u = new URL(url);
        const r = request({ host: u.hostname, port: u.port, method, path, headers: { Host: "evil.example:80", "Content-Type": "application/json" } }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        r.on("error", reject);
        r.end(method === "PUT" ? JSON.stringify({ uses: { chat: false } }) : undefined);
      });
    expect(await call("GET", "/v1/keys")).toBe(403);
    expect(await call("PUT", "/v1/keys/anthropic")).toBe(403);
    expect(await call("DELETE", "/v1/keys/anthropic")).toBe(403);
  });
});
