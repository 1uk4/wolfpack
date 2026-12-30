import { describe, expect, it } from "vitest";
import { fakeNetwork } from "./__fixtures__/connect.js";
import { guardedFetch } from "./guarded-fetch.js";
import { current, Operation } from "./operation.js";

describe("guardedFetch", () => {
  it("never sends the key to another origin", async () => {
    let dialled = 0;
    const network = { ...fakeNetwork(), dial: () => (dialled++, "127.0.0.1") };
    const url = new URL("http://svc.test:1/mcp");
    const fetch = guardedFetch(
      { url, approvedPrivateOrigin: url.origin, keyHeader: { name: "authorization", value: "k" }, maxResponseBytes: 100 },
      network,
    );
    const op = new Operation(1000);
    await expect(current.run(op, () => fetch("http://other.test:1/mcp"))).rejects.toMatchObject({ kind: "refused_address" });
    op.end();
    expect(dialled).toBe(0);
  });
});
