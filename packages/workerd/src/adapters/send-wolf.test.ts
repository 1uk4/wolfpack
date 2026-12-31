import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { sendToWolf } from "./send-wolf.js";

const closers: Array<() => void> = [];
afterEach(() => {
  for (const c of closers.splice(0)) c();
});

async function wolfd(status: number, answer: object) {
  const got: unknown[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    got.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(answer));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(() => server.close());
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, got };
}
const args = { wolf: "alpha", requestId: "r1", text: "é漢😀".repeat(8000) };
const notFound = (message: string) => ({ error: { code: "not_found", message } });

describe("sendToWolf", () => {
  it("passes the largest text on whole and returns wolfd's outcome", async () => {
    const w = await wolfd(200, { outcome: "accepted" });
    expect(await sendToWolf(w.url, args)).toEqual({ outcome: "accepted" });
    expect(w.got).toEqual([args]);
  });

  it("calls a wolfd without the route unsupported, and any other failure unavailable", async () => {
    const old = await wolfd(404, notFound("no route /v1/wolves/alpha/send"));
    expect(await sendToWolf(old.url, args)).toEqual({ outcome: "unsupported" });
    const other = await wolfd(404, notFound("unknown wolf alpha"));
    expect(await sendToWolf(other.url, args)).toEqual({ outcome: "unavailable" });
    expect(await sendToWolf(undefined, args)).toEqual({ outcome: "unavailable" });
    expect(await sendToWolf("http://127.0.0.1:1", args)).toEqual({ outcome: "unavailable" });
  });
});
