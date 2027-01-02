import { afterEach, describe, expect, it } from "vitest";
import { connect } from "./__fixtures__/connect.js";
import { fakeService } from "./testing/index.js";

let service: Awaited<ReturnType<typeof fakeService>>;
afterEach(() => service.close());

describe("a caller that gives up", () => {
  it.each([["server/discover"], ["initialize"], ["notifications/initialized"]])(
    "ends a connect at once while the service sits on %s",
    async (step) => {
      const reached = Promise.withResolvers<void>();
      service = await fakeService({ era: "old", hook: (_, __, rpc) => rpc.method === step && (reached.resolve(), true) });
      const giveUp = new AbortController();
      const connecting = connect(service, { signal: giveUp.signal, timeoutMs: 20_000 });
      await reached.promise;
      giveUp.abort();
      await expect(connecting).rejects.toMatchObject({ kind: "aborted" });
    },
    4000,
  );
});

describe("an answer stream that ends without an answer", () => {
  it.each([["server/discover"], ["initialize"], ["tools/list"]])(
    "leaves the caller able to give up during %s",
    async (step) => {
      const reached = Promise.withResolvers<void>();
      service = await fakeService({
        era: step === "initialize" ? "old" : "new",
        hook: (_, res, rpc) => {
          if (rpc.method !== step) return false;
          res.writeHead(200, { "content-type": "text/event-stream" });
          res.end("id: 1\nretry: 10\ndata: \n\n");
          reached.resolve();
          return true;
        },
      });
      const giveUp = new AbortController();
      const listing = connect(service, { signal: giveUp.signal, timeoutMs: 20_000 }).then((c) => c.listTools({ signal: giveUp.signal }));
      const settled = expect(listing).rejects.toMatchObject({ kind: "aborted" });
      await reached.promise;
      setTimeout(() => giveUp.abort(), 100);
      await settled;
    },
    4000,
  );
});
