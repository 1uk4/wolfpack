import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { systemNetwork } from "../../../../gateway/dist/network.js";
import { connectionsHub, seal } from "../adapters/connections.js";
import { googleUrl, storedSignIn, TOKEN } from "./__fixtures__/google.js";
import { fakeHub } from "./__fixtures__/hub.js";
import { testOptions } from "./__fixtures__/options.js";
import { createConnections } from "@wolfpack/connections";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const step of cleanup.splice(0).reverse()) await step();
});

it("fails a connection whose test gave no fakes before any name is resolved", async () => {
  const resolve = vi.spyOn(systemNetwork, "resolve").mockRejectedValue(new Error("a test reached the network"));
  const den = mkdtempSync(join(tmpdir(), "wolfd-nonet-"));
  cleanup.push(() => rmSync(den, { recursive: true, force: true }));
  const hub = await fakeHub();
  cleanup.push(() => hub.close());
  hub.rules = [{ id: "cn-g", service: "google", allow: [] }];
  storedSignIn(den, "cn-g", { url: googleUrl(), origin: "http://google.test:1", accessToken: TOKEN });
  const c = createConnections(testOptions({ den, wolf: "w1", hub: connectionsHub({ url: hub.url, token: "t" }, "w1"), seal, log: () => {} }));
  cleanup.push(() => c.stop());
  await c.sync();

  await expect(c.tools("cn-g")).rejects.toThrow("this test gave no fake for oauth.tokenKeeper");
  expect(resolve).not.toHaveBeenCalled();
});
