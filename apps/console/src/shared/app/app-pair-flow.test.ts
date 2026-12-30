import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { autoPair, pairErrorMessage, pairPrefill, repairMessage, routeGate } from "./pair-flow.ts";

describe("routeGate", () => {
  it("sends an unpaired browser to the pair page from anywhere else", () => {
    assert.equal(routeGate({ paired: false, path: "/work" }), "/pair");
    assert.equal(routeGate({ paired: false, path: "/" }), "/pair");
    assert.equal(routeGate({ paired: false, path: "/design" }), "/pair");
  });

  it("leaves the pair page alone when unpaired, and every page when paired", () => {
    assert.equal(routeGate({ paired: false, path: "/pair" }), null);
    assert.equal(routeGate({ paired: true, path: "/work" }), null);
  });

  it("sends a paired browser off the pair page to the root", () => {
    assert.equal(routeGate({ paired: true, path: "/pair" }), "/");
  });
});

describe("pairPrefill", () => {
  it("takes the code from ?code= or ?token= in the page query or the hash query", () => {
    assert.equal(pairPrefill("?code=abc123", "#/pair"), "abc123");
    assert.equal(pairPrefill("?token=xyz", ""), "xyz");
    assert.equal(pairPrefill("", "#/pair?code=from-hash"), "from-hash");
  });

  it("is empty when neither is present", () => {
    assert.equal(pairPrefill("?x=1", "#/pair"), "");
  });
});

describe("autoPair", () => {
  const code = "AbC_-123AbC_-123";

  it("pairs once with a valid code and drops the code from the URL", async () => {
    const calls: string[] = [];
    let replaced = 0;
    const r = await autoPair(code, { pair: async (c) => void calls.push(c), isPaired: () => true, replaceUrl: () => void replaced++ });
    assert.deepEqual(calls, [code]);
    assert.equal(replaced, 1);
    assert.deepEqual(r, { status: "paired" });
  });

  it("reports the inline error on failure, drops the spent code from the URL and does not retry", async () => {
    let attempts = 0;
    let replaced = 0;
    const pair = async (): Promise<void> => {
      attempts++;
      throw Object.assign(new Error("used"), { status: 401 });
    };
    const r = await autoPair(code, { pair, isPaired: () => true, replaceUrl: () => void replaced++ });
    assert.equal(attempts, 1);
    assert.equal(replaced, 1);
    assert.equal(r.status, "failed");
    assert.match((r as { error: string }).error, /code was not accepted/i);
  });

  it("does not auto-submit a malformed code", async () => {
    let attempts = 0;
    const r = await autoPair("too-short", { pair: async () => void attempts++, isPaired: () => true, replaceUrl: () => {} });
    assert.equal(attempts, 0);
    assert.deepEqual(r, { status: "skipped" });
  });

  it("drops the code from the URL when the token could not be saved", async () => {
    let replaced = 0;
    const r = await autoPair(code, { pair: async () => {}, isPaired: () => false, replaceUrl: () => void replaced++ });
    assert.equal(r.status, "failed");
    assert.equal(replaced, 1);
  });
});

describe("messages", () => {
  it("explains a rejected code", () => {
    // V1ClientError carries the HTTP status; the flow reads only that.
    const e = Object.assign(new Error("bad code"), { code: "unauthenticated", status: 401 });
    assert.match(pairErrorMessage(e), /code was not accepted/i);
  });

  it("says the hub could not be reached when the request itself failed", () => {
    assert.match(pairErrorMessage(new TypeError("Failed to fetch")), /could not reach/i);
  });

  it("asks to pair again after a 401 dropped the token", () => {
    assert.match(repairMessage(), /pair again/i);
  });
});
