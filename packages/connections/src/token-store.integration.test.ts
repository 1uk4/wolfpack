import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createDenStore } from "./den-store.js";
import { createSignInStore } from "./token-store.js";
import { testFolder } from "./__fixtures__/folder.js";

const CHILD = fileURLToPath(new URL("./__fixtures__/sign-in-child.ts", import.meta.url));
const out = mkdtempSync(join(tmpdir(), "sign-in-child-"));
const bundle = join(out, "child.mjs");
beforeAll(() => build({ entryPoints: [CHILD], outfile: bundle, bundle: true, platform: "node", format: "esm", logLevel: "error" }));
afterAll(() => rmSync(out, { recursive: true, force: true }));
const children: ChildProcess[] = [];
let cleanUp = () => {};
afterEach(() => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
  cleanUp();
});

async function setup() {
  const seen: string[] = [];
  let current = "refresh-1";
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const used = new URLSearchParams(body).get("refresh_token") ?? "";
    seen.push(used);
    if (used !== current) return void res.writeHead(400).end(JSON.stringify({ error: "invalid_grant" }));
    const n = seen.length + 1;
    current = `refresh-${n}`;
    setTimeout(() => res.end(JSON.stringify({ token_type: "Bearer", access_token: `access-${n}`, refresh_token: current, expires_in: 3600 })), 300);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const origin = `http://svc.test:${(server.address() as { port: number }).port}`;
  const den = mkdtempSync(join(tmpdir(), "sign-ins-"));
  cleanUp = () => {
    server.closeAllConnections();
    server.close();
    rmSync(den, { recursive: true, force: true });
  };
  createDenStore(testFolder(den)).open(expect.unreachable);
  const store = createSignInStore(testFolder(den));
  await store.locked("cn-a", (entry) =>
    entry.write({
      session: { issuer: origin, tokenEndpoint: `${origin}/token`, client: { id: "c", authMethod: "none" }, approvedPrivateOrigin: origin },
      tokens: { accessToken: "access-1", refreshToken: "refresh-1", expiresAtMs: 1 },
      savedAtMs: 1,
    }),
  );
  return { den, seen, store };
}

async function start(den: string, mode: string) {
  const child = spawn(process.execPath, [bundle, den, mode], { stdio: ["ignore", "inherit", "inherit", "ipc"] });
  children.push(child);
  const next = () =>
    new Promise<string>((resolve, reject) => {
      child.once("message", (m) => resolve(String(m)));
      child.once("exit", (code) => reject(new Error(`the child ended with ${code}`)));
    });
  expect(await next()).toBe("ready");
  return {
    child,
    go() {
      const answer = next();
      child.send("go");
      return answer;
    },
  };
}

describe("a sign-in shared by processes", () => {
  it("is renewed once when two find it expired at the same time", async () => {
    const { den, seen, store } = await setup();
    const both = await Promise.all([start(den, "renew"), start(den, "renew")]);
    expect(await Promise.all(both.map((c) => c.go()))).toEqual(["access-2", "access-2"]);
    expect(seen).toEqual(["refresh-1"]);
    expect((await store.read("cn-a"))?.tokens.refreshToken).toBe("refresh-2");
  });

  it("is renewed by the next process when the one holding the lock dies", async () => {
    const { den, seen } = await setup();
    const holder = await start(den, "hold");
    expect(await holder.go()).toBe("held");
    const gone = new Promise((done) => holder.child.once("exit", done));
    holder.child.kill("SIGKILL");
    await gone;
    const next = await start(den, "renew");
    expect(await next.go()).toBe("access-2");
    expect(seen).toEqual(["refresh-1"]);
  });
});
