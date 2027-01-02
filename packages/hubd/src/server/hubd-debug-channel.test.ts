import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { seedFixture } from "../testing/fixture.js";
import { createHubServer, type HubServer } from "../server.js";

let dir = "";
let hub: HubServer | undefined;
const seen: unknown[] = [];
const on = (message: unknown) => {
  const { req, res, m } = message as { req: { method: string }; res: { headersSent: boolean }; m: { route: { path: string } } };
  seen.push([req.method, res.headersSent, m.route.path]);
};
afterEach(async () => {
  unsubscribe("wolfpack:hub.request", on);
  await hub?.close();
  rmSync(dir, { recursive: true, force: true });
});

it("publishes each request and its route on the debug channel before anything is answered", async () => {
  dir = mkdtempSync(join(tmpdir(), "hubd-debug-"));
  seedFixture(dir);
  hub = await createHubServer({ dataDir: dir, port: 0 });
  subscribe("wolfpack:hub.request", on);
  await (await fetch(`${hub.url}/v1/work/work-wolfpack-nope`)).arrayBuffer();
  expect(seen).toEqual([["GET", false, "/v1/work/:id"]]);
});
