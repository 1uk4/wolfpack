import http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { fakeNetwork } from "./__fixtures__/connect.js";
import { guardedFetch, guardedRequesterOn, type GuardedRequest } from "./guarded-fetch.js";
import type { Network } from "./network.js";
import { current, Operation } from "./operation.js";

describe("guardedFetch", () => {
  it("never sends the key to another origin", async () => {
    let dialled = 0;
    const network = { ...fakeNetwork(), dial: () => (dialled++, "127.0.0.1") };
    const url = new URL("http://svc.test:1/mcp");
    const fetch = guardedFetch({ url, approvedPrivateOrigin: url.origin, keyHeader: { name: "authorization", value: "k" }, maxResponseBytes: 100 }, network);
    const op = new Operation(1000);
    await expect(current.run(op, () => fetch("http://other.test:1/mcp"))).rejects.toMatchObject({ kind: "refused_address" });
    op.end();
    expect(dialled).toBe(0);
  });
});

describe("guarded request", () => {
  let server: http.Server | undefined;
  afterEach(async () => {
    server?.closeAllConnections();
    await new Promise((done) => (server ? server.close(done) : done(undefined)));
    server = undefined;
  });

  async function serve(handle: (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void) {
    const seen: { method: string | undefined; headers: http.IncomingHttpHeaders; body: string }[] = [];
    server = http.createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      seen.push({ method: req.method, headers: req.headers, body });
      handle(req, res, body);
    });
    await new Promise<void>((done) => server?.listen(0, "127.0.0.1", done));
    const origin = `http://svc.test:${(server.address() as { port: number }).port}`;
    const ask = (request: Partial<GuardedRequest> = {}, network: Network = fakeNetwork()) =>
      guardedRequesterOn(network, { allowedOrigins: [], approvedPrivateOrigin: origin })({
        method: "GET",
        url: `${origin}/a?token=query-secret`,
        maxResponseBytes: 100,
        timeoutMs: 3000,
        ...request,
      });
    return { origin, seen, ask };
  }

  async function failure(promise: Promise<unknown>) {
    const error = await promise.then(
      () => expect.unreachable("the request succeeded"),
      (e: Error & { kind: string; sent: boolean }) => e,
    );
    expect(`${error.message} ${JSON.stringify(error)} ${String(error.cause)}`).not.toMatch(/secret/);
    return { kind: error.kind, sent: error.sent };
  }

  it("sends the caller's method, headers and body, and returns 4xx and 5xx answers", async () => {
    const { ask, seen } = await serve((req, res) => res.writeHead(req.method === "DELETE" ? 503 : 401, { "www-authenticate": "Bearer" }).end("why"));
    const answer = await ask({ method: "PATCH", headers: { Authorization: "Bearer t", "If-Match": '"3"' }, body: "é=1" });
    expect([answer.status, answer.headers.get("www-authenticate"), answer.body]).toEqual([401, "Bearer", "why"]);
    expect(await ask({ method: "DELETE", body: "gone" })).toMatchObject({ status: 503, body: "why" });
    expect(seen).toMatchObject([
      { method: "PATCH", body: "é=1", headers: { authorization: "Bearer t", "if-match": '"3"' } },
      { method: "DELETE", body: "gone" },
    ]);
  });

  it("refuses an unlisted origin and URL credentials before any name lookup", async () => {
    const { ask, origin, seen } = await serve((_, res) => res.end());
    let lookups = 0;
    const network = { ...fakeNetwork(), resolve: async () => (lookups++, []) };
    expect(await failure(ask({ url: "https://other.test/?k=query-secret" }, network))).toEqual({ kind: "refused_address", sent: false });
    const withUser = origin.replace("//", "//user:secret@");
    expect(await failure(ask({ url: withUser }, network))).toEqual({ kind: "invalid_config", sent: false });
    expect([lookups, seen.length]).toEqual([0, 0]);
  });

  it("gives a listed origin no private address, and never an approved one a forbidden address", async () => {
    const { ask, origin, seen } = await serve((_, res) => res.end());
    const listed = guardedRequesterOn(fakeNetwork(), { allowedOrigins: ["https://other.test"] });
    const request = { method: "GET", url: "https://other.test/", maxResponseBytes: 1, timeoutMs: 1000 } as const;
    expect(await failure(listed(request))).toEqual({ kind: "private_network", sent: false });
    expect(await failure(ask({ url: origin }, fakeNetwork("127.0.0.1")))).toEqual({ kind: "refused_address", sent: false });
    expect(seen).toHaveLength(0);
  });

  it("refuses headers it owns and values with line breaks", async () => {
    const { ask, seen } = await serve((_, res) => res.end());
    for (const name of ["Host", "Accept-Encoding", "Connection", "Content-Length", "Transfer-Encoding", "Upgrade", "TE", "Trailer", "Expect"])
      expect(await failure(ask({ headers: { [name]: "x" } }))).toEqual({ kind: "invalid_config", sent: false });
    for (const headers of [{ Authorization: "secret\r\nX-Other: 1" }, { "X-secret\r\nX-Other": "1" }])
      expect(await failure(ask({ headers }))).toEqual({ kind: "invalid_config", sent: false });
    expect(seen).toHaveLength(0);
  });

  it("stops reading a body past the cap, declared length or not", async () => {
    const { ask } = await serve((req, res) => {
      res.write("secret".repeat(10));
      res.write("secret".repeat(10));
      if (req.method === "GET") res.end();
    });
    expect((await ask({ maxResponseBytes: 120 })).body).toHaveLength(120);
    expect(await failure(ask({ method: "POST", maxResponseBytes: 119 }))).toEqual({ kind: "too_large", sent: true });
  });

  it("does not follow a redirect", async () => {
    const { ask, seen } = await serve((_, res) => res.writeHead(307, { location: "/b" }).end());
    expect(await failure(ask({ method: "POST", body: "secret" }))).toEqual({ kind: "redirect", sent: true });
    expect(seen).toHaveLength(1);
  });

  it.each(["POST", "PUT"] as const)("sends a %s once and says it may have arrived when the answer is lost", async (method) => {
    const { ask, seen } = await serve((req) => req.socket.destroy());
    const network = { ...fakeNetwork(), resolve: async () => ["10.0.0.5", "10.0.0.6"].map((address) => ({ address, family: 4 })) };
    expect(await failure(ask({ method, body: "secret" }, network))).toEqual({ kind: "unreachable", sent: true });
    expect(seen).toMatchObject([{ method, body: "secret" }]);
  });

  it("tries the next address while nothing was sent", async () => {
    const { ask } = await serve((_, res) => res.end("ok"));
    const network = {
      ...fakeNetwork(),
      resolve: async () => ["10.0.0.5", "10.0.0.6"].map((address) => ({ address, family: 4 })),
      dial: (address: string) => (address === "10.0.0.5" ? "127.0.0.2" : "127.0.0.1"),
    };
    expect((await ask({}, network)).body).toBe("ok");
  });

  it("applies the caller's time limit and abort signal", async () => {
    const { ask } = await serve((_, res) => void res.write("secret"));
    expect(await failure(ask({ timeoutMs: 200 }))).toEqual({ kind: "timeout", sent: true });
    expect(await failure(ask({ signal: AbortSignal.abort() }))).toEqual({ kind: "aborted", sent: false });
  });

  it("says the request may have arrived when it is aborted while the answer is read", async () => {
    const abort = new AbortController();
    const { ask } = await serve((_, res) => {
      res.write("secret");
      setTimeout(() => abort.abort(), 50);
    });
    expect(await failure(ask({ signal: abort.signal }))).toEqual({ kind: "aborted", sent: true });
  });

  it("fails at once when the service switches protocols", async () => {
    const { ask } = await serve((req) => void req.socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: x\r\n\r\n"));
    expect(await failure(ask({ method: "POST", body: "secret" }))).toEqual({ kind: "unreachable", sent: true });
  });

  it.each(["https://x.test/", "https://X.test", "https://x.test:443", "ftp://x.test", "null", "x"])("refuses %s as a configured origin", (origin) => {
    const invalid = expect.objectContaining({ kind: "invalid_config" });
    expect(() => guardedRequesterOn(fakeNetwork(), { allowedOrigins: [origin] })).toThrow(invalid);
    expect(() => guardedRequesterOn(fakeNetwork(), { allowedOrigins: [], approvedPrivateOrigin: origin })).toThrow(invalid);
  });
});
