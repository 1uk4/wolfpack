import { createServer } from "node:http";
import { afterEach, expect, it } from "vitest";
import { wolfUsageSource } from "./ask-wolf.js";

const closers: (() => void)[] = [];
afterEach(() => {
  while (closers.length) closers.pop()!();
});

const good = {
  machine: "alpha",
  days: [
    {
      day: "2026-12-01",
      rows: [{ wolf: "w", step: "chat", calls: 1, input: 1, output: 1, cacheRead: 0, cacheWrite: 0, apiUsd: 0, notionalUsd: 0, otherUsd: 0, unpriced: 1 }],
    },
  ],
};

async function wolfd(status: number, body: unknown) {
  const asked: string[] = [];
  const s = createServer((req, res) => {
    asked.push(req.url!);
    res.writeHead(status);
    res.end(JSON.stringify(body));
  });
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  closers.push(() => s.close());
  const url = `http://127.0.0.1:${(s.address() as { port: number }).port}`;
  return { asked, source: wolfUsageSource({ configs: () => [{ identity: { name: "w" } }], upstream: () => url }, "alpha", 1000) };
}

it("asks the wolf for its totals for this machine", async () => {
  const w = await wolfd(200, good);
  expect(w.source.names()).toEqual(["w"]);
  expect(await w.source.usage("w")).toEqual(good);
  expect(w.asked).toEqual(["/v1/wolves/w/usage?machine=alpha"]);
});

it("gives no answer for an older wolfd without the route, a malformed answer, or a wolf that is not running", async () => {
  const old = await wolfd(404, { error: { code: "not_found", message: "no route" } });
  await expect(old.source.usage("w")).rejects.toThrow("404");
  const bad = await wolfd(200, { machine: "alpha", days: [{ day: "yesterday", rows: [] }] });
  await expect(bad.source.usage("w")).rejects.toThrow("day");
  const down = wolfUsageSource({ configs: () => [], upstream: () => undefined }, "alpha", 1000);
  await expect(down.usage("w")).rejects.toThrow("not online");
});
