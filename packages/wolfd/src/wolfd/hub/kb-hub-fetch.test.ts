import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { fetchKbEntryFromHub } from "./kb-hub-fetch.js";

let srv: Server | undefined;
afterEach(() => void srv?.close());
async function hub(handler: (auth: string | undefined, url: string) => [number, unknown]): Promise<string> {
  srv = createServer((req, res) => {
    const [code, body] = handler(req.headers.authorization, req.url ?? "");
    res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(body));
  });
  await new Promise<void>((r) => srv!.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
}

describe("fetchKbEntryFromHub", () => {
  it("fetches the entry with the bearer token and says it came from the hub", async () => {
    let seen = "";
    const url = await hub((auth, u) => ((seen = `${auth} ${u}`), [200, { body: { id: "kb-a-b1", title: "T", body: "hello" } }]));
    const r = await fetchKbEntryFromHub({ url, token: "tok" }, "kb-a-b1");
    expect(seen).toBe("Bearer tok /v1/kb/entries/kb-a-b1");
    expect(r).toEqual({ ok: true, text: "(from the hub: not in the local KB mirror)\n# T\n\nhello" });
  });
  it("reports a hub error without the token", async () => {
    const url = await hub(() => [500, {}]);
    const r = await fetchKbEntryFromHub({ url, token: "sekret" }, "kb-a-b1");
    expect(r).toEqual({ ok: false, error: "the hub answered HTTP 500" });
  });
  it("reports an unreachable hub", async () => {
    const r = await fetchKbEntryFromHub({ url: "http://127.0.0.1:1", token: "sekret" }, "kb-a-b1");
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain("sekret");
  });
});
