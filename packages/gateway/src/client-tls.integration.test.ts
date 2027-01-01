import https from "node:https";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connect } from "./__fixtures__/connect.js";
import { fakeNetwork } from "./testing/index.js";
import { selfSigned } from "./__fixtures__/self-signed.js";

const servers: https.Server[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
});

/** A server with a fresh self-signed certificate for `name`; it records whether any request arrived. */
async function tlsServer(name: string) {
  const { key, cert } = selfSigned(name);
  const requests: string[] = [];
  const server = https.createServer({ key, cert }, (req, res) => {
    requests.push(req.url ?? "");
    res.writeHead(401).end();
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const origin = `https://svc.test:${(server.address() as { port: number }).port}`;
  return { origin, url: `${origin}/mcp`, cert, requests };
}

describe("TLS", () => {
  it("checks the certificate against the service's name, not the address", async () => {
    const good = await tlsServer("svc.test");
    await expect(connect(good, {}, { ...fakeNetwork(), ca: good.cert })).rejects.toMatchObject({ kind: "wrong_key" });
    const other = await tlsServer("other.test");
    await expect(connect(other, {}, { ...fakeNetwork(), ca: other.cert })).rejects.toMatchObject({ kind: "unreachable" });
    expect(other.requests).toHaveLength(0);
  });

  it("checks the certificate even when the environment turns checking off", async () => {
    vi.stubEnv("NODE_TLS_REJECT_UNAUTHORIZED", "0");
    const service = await tlsServer("svc.test");
    await expect(connect(service)).rejects.toMatchObject({ kind: "unreachable" });
    expect(service.requests).toHaveLength(0);
  });
});
