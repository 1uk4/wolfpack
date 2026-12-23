/** The relay's hub-made fan-out read (needs-you): a stub link that answers, or never answers, per wolf. */
import { describe, expect, it } from "vitest";
import type { LinkFrame } from "@wolfpack/protocol";
import type { Link } from "../registry/link.js";
import { createRelay } from "./index.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function setup(names: string[], headTimeoutMs = 60_000) {
  const sent: Array<Extract<LinkFrame, { t: "req" }>> = [];
  const link = {
    presence: () => "online",
    epoch: () => 1,
    relayHeadTimeoutMs: headTimeoutMs,
    sendToHost: (_h: string, f: LinkFrame) => (f.t === "req" && sent.push(f), true),
  } as unknown as Link;
  const registry = { list: () => names.map((name) => ({ name, host: "h" })) } as never;
  const relay = createRelay({ link, registry, log: () => {} });
  const head = (id: string) => relay.onFrame("h", 1, { t: "res", id, status: 200, headers: {} });
  const body = (id: string, json: unknown) => {
    relay.onFrame("h", 1, { t: "chunk", id, seq: 0, enc: "b64", data: Buffer.from(JSON.stringify(json)).toString("base64") });
    relay.onFrame("h", 1, { t: "end", id });
  };
  return { relay, sent, head, body };
}
const paths = (w: string) => [`/cards/${w}`, "/threads"];

describe("relay.readWolves", () => {
  it("returns at the deadline with the wolves that answered, and names the one that never answers as unavailable", async () => {
    const { relay, sent, head, body } = setup(["fast", "silent"]);
    const read = relay.readWolves(paths, { deadlineMs: 80 });
    await sleep(20);
    for (const f of sent.filter((r) => r.wolf === "fast")) {
      head(f.id);
      body(f.id, { ok: true });
    }
    const out = await read;
    expect([...out.answers.keys()]).toEqual(["fast"]);
    expect(out.unavailable).toEqual(["silent"]);
    expect(out.wolves).toEqual(["fast", "silent"]);
  });

  it("asks at most 8 wolves at a time, a wolf's two reads in parallel", async () => {
    const { relay, sent } = setup(Array.from({ length: 20 }, (_, i) => `w${i}`));
    void relay.readWolves(paths, { deadlineMs: 60 });
    await sleep(30);
    expect(sent).toHaveLength(16);
    expect(new Set(sent.map((r) => r.wolf)).size).toBe(8);
    await sleep(80);
  });

  it("cuts off a wolf that sends its head and then stalls mid-body", async () => {
    const { relay, sent, head } = setup(["stall"], 60);
    const read = relay.readWolves(paths, { deadlineMs: 5_000 });
    await sleep(10);
    for (const f of sent) head(f.id);
    const t0 = Date.now();
    const out = await read;
    expect(out.unavailable).toEqual(["stall"]);
    expect(Date.now() - t0).toBeLessThan(1_000);
  });
});
