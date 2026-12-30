import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import https from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connect, fakeNetwork } from "./__fixtures__/connect.js";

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
  const dir = mkdtempSync(join(tmpdir(), "gateway-tls-"));
  const [keyFile, certFile] = [join(dir, "key.pem"), join(dir, "cert.pem")];
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      `/CN=${name}`,
      "-addext",
      `subjectAltName=DNS:${name}`,
      "-keyout",
      keyFile,
      "-out",
      certFile,
    ],
    { stdio: "ignore" },
  );
  const cert = readFileSync(certFile, "utf8");
  const requests: string[] = [];
  const server = https.createServer({ key: readFileSync(keyFile), cert }, (req, res) => {
    requests.push(req.url ?? "");
    res.writeHead(401).end();
  });
  rmSync(dir, { recursive: true, force: true });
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
