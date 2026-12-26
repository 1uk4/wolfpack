import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { HttpError } from "../http-error.js";
import { Router, type RouteDef } from "./router.js";
import type { WolfdContext } from "../wolfd-context.js";

const svc = {} as WolfdContext;
let server: Server | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

async function boot(defs: RouteDef[], checkWolf: (n: string) => void = () => {}) {
  const router = new Router({ defs, svc, checkWolf, health: () => ({ ok: true }) });
  server = createServer((req, res) => router.serve(req, res));
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return (method: string, path: string, headers: Record<string, string> = {}) => fetch(base + path, { method, headers });
}

const echo: RouteDef = { key: "GET /v1/wolves/:name/prompts/:id", wolfScoped: true, handler: (c) => c.json(200, c.params) };

describe("wolfd router", () => {
  it("dispatches by method and path with decoded params, and serves /healthz", async () => {
    const call = await boot([echo]);
    const r = await call("GET", "/v1/wolves/w1/prompts/a%20b");
    expect(r.status).toBe(200);
    expect(r.headers.get("x-protocol-version")).toBe("1");
    expect(await r.json()).toEqual({ name: "w1", id: "a b" });
    expect(await (await call("GET", "/healthz")).json()).toEqual({ ok: true });
  });

  it("answers 404 not_found for an unknown path and invalid_request for a wrong method", async () => {
    const call = await boot([echo]);
    const nf = await call("GET", "/v1/nope");
    expect(nf.status).toBe(404);
    expect((await nf.json()).error.code).toBe("not_found");
    const wm = await call("POST", "/v1/wolves/w1/prompts/x");
    expect(wm.status).toBe(400);
    expect((await wm.json()).error.message).toBe("method POST not allowed");
  });

  it("rejects a bad or different protocol version header", async () => {
    const call = await boot([echo]);
    const bad = await call("GET", "/v1/wolves/w1/prompts/x", { "x-protocol-version": "abc" });
    expect((await bad.json()).error.code).toBe("invalid_request");
    const other = await call("GET", "/v1/wolves/w1/prompts/x", { "x-protocol-version": "999" });
    expect((await other.json()).error.code).toBe("version_mismatch");
  });

  it("runs checkWolf for wolfScoped routes before the handler", async () => {
    const call = await boot([echo], (n) => {
      if (n !== "mine") throw new HttpError("not_found", `wolf ${n}`);
    });
    expect((await call("GET", "/v1/wolves/other/prompts/x")).status).toBe(404);
    expect((await call("GET", "/v1/wolves/mine/prompts/x")).status).toBe(200);
  });

  it("maps an HttpError to the v1 envelope with Retry-After", async () => {
    const call = await boot([
      {
        key: "GET /v1/wolves",
        handler: () => {
          throw new HttpError("rate_limited", "slow down", undefined, { retryAfterSeconds: 7 });
        },
      },
    ]);
    const r = await call("GET", "/v1/wolves");
    expect(r.status).toBe(429);
    expect(r.headers.get("retry-after")).toBe("7");
    expect((await r.json()).error).toMatchObject({ code: "rate_limited", message: "slow down" });
  });

  it("throws at construction on a duplicate key", () => {
    expect(() => new Router({ defs: [echo, echo], svc, checkWolf: () => {}, health: () => ({}) })).toThrow(
      "duplicate route def GET /v1/wolves/:name/prompts/:id",
    );
  });

  it("checks the wolf before the body: a wrong wolf with a malformed body gets the wrong-wolf error", async () => {
    const put: RouteDef = {
      key: "PUT /v1/wolves/:name/settings",
      wolfScoped: true,
      handler: async (c) => {
        if ((await c.body()) === undefined) throw new HttpError("invalid_request", "bad body");
        c.json(200, {});
      },
    };
    await boot([put], (n) => {
      if (n !== "mine") throw new HttpError("not_found", `wolf ${n}`);
    });
    const url = `http://127.0.0.1:${(server!.address() as AddressInfo).port}/v1/wolves/other/settings`;
    const r = await fetch(url, { method: "PUT", headers: { "Content-Type": "application/json" }, body: "{not json" });
    expect(r.status).toBe(404);
    expect((await r.json()).error).toMatchObject({ code: "not_found", message: "wolf other" });
  });
});
