import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import type { HostEntry } from "../config.js";
import { RemoteBackend } from "./remote.js";

let server: Server | undefined;
afterEach(async () => {
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
});

/** A host agent answering GET /logs/<wolf> with these tails in turn (the last repeats), recording the request headers. */
async function agent(tails: string[][]) {
  const seen: Array<{ url: string; headers: IncomingHttpHeaders }> = [];
  let n = 0;
  server = createServer((req, res) => {
    seen.push({ url: req.url ?? "", headers: req.headers });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ lines: tails[Math.min(n++, tails.length - 1)] }));
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  const host = { address: "127.0.0.1", port: (server.address() as AddressInfo).port, apiKey: "agent-key", ssh: { user: "u", key: "k", port: 22 } } as HostEntry;
  return { host, seen };
}

describe("RemoteBackend logs (through the SDK)", () => {
  it("reads a wolf's tail from the agent and identifies itself as a versioned client", async () => {
    const { host, seen } = await agent([["a", "b"]]);
    const lines = await new RemoteBackend("vps", host).logs("ranger", { lines: 50 });
    expect(lines).toEqual(["a", "b"]);
    expect(seen[0]!.url).toBe("/logs/ranger?lines=50");
    expect(seen[0]!.headers["x-api-key"]).toBe("agent-key");
    expect(seen[0]!.headers["x-wolfpack-client"]).toBe(`wolfpack-cli/${(JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string }).version}`);
  });

  it("follow prints the tail, then only lines that are new", async () => {
    const { host } = await agent([["a", "b"], ["a", "b", "c"]]);
    const got: string[] = [];
    const ctl = new AbortController();
    await new RemoteBackend("vps", host).follow("ranger", (l) => { got.push(l); if (l === "c") ctl.abort(); }, 50, { signal: ctl.signal, pollMs: 10 });
    expect(got).toEqual(["a", "b", "c"]);
  });
});
