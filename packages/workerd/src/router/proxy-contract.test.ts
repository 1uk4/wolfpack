import { afterAll, beforeAll } from "vitest";
import { runContractSuite } from "@wolfpack/protocol/testing";
import { StubServer } from "@wolfpack/protocol/testing";
import { WorkerdServer } from "./proxy.js";
import { staticRegistry } from "../adapters/registry.js";

/**
 * The /v1 contract run against workerd's PROXIED base URL, with a protocol StubServer as the upstream wolf
 * (registry injected). Proves the proxy preserves contract semantics end to end.
 */
const stub = new StubServer({ delayMs: 15 });
let proxy: WorkerdServer;
let url = "";
beforeAll(async () => {
  const upstream = await stub.listen();
  proxy = new WorkerdServer({ registry: staticRegistry({ "howler": upstream, alpha: upstream }) });
  url = await proxy.listen();
});
afterAll(async () => {
  await proxy.close();
  await stub.close();
});

runContractSuite(() => url, { raiseCard: (id) => stub.raiseCard(id) });
