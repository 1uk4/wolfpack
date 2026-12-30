import { afterEach, describe, expect, it } from "vitest";
import { fakeNetwork } from "./__fixtures__/connect.js";
import { fakeAuth } from "./__fixtures__/fake-auth.js";
import { gatewayOn } from "./index.js";

let fake: Awaited<ReturnType<typeof fakeAuth>> | undefined;
afterEach(async () => {
  await fake?.close();
  fake = undefined;
});

const limits = { timeoutMs: 3000 };

describe("gatewayOn", () => {
  it("reaches a fake through the given network and keeps the address checks", async () => {
    fake = await fakeAuth();
    const service = { url: fake.url, approvedPrivateOrigin: fake.origin };
    await expect(gatewayOn(fakeNetwork()).startSignIn({ service, ...limits })).resolves.toMatchObject({ issuer: fake.origin });

    const loopback = gatewayOn(fakeNetwork("127.0.0.1")).guardedRequester({ allowedOrigins: ["https://www.googleapis.com"] });
    await expect(loopback({ method: "GET", url: "https://www.googleapis.com/", headers: {}, maxResponseBytes: 100, ...limits })).rejects.toMatchObject({
      kind: "refused_address",
      sent: false,
    });
  });
});
