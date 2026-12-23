import { mountView, text, tick, unmountView } from "../../testing/mount-view.tsx";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { useEffect } from "react";

const { validateNewWolf, mapNewWolfError, defaultModelId } = await import("./new-wolf.ts");
const { useCreateWolf } = await import("./hooks.ts");
const { DoneNote } = await import("./views/new-wolf.tsx");
afterEach(() => unmountView());

describe("new wolf rules", () => {
  it("rejects a bad name and missing picks, accepts a good one", () => {
    assert.equal(validateNewWolf({ name: "Bad Name", machine: "", domain: "", model: "" }).name !== undefined, true);
    assert.deepEqual(validateNewWolf({ name: "ok-1", machine: "m", domain: "d", model: "x" }), {});
  });
  it("maps a hub 400 field to its input", () => {
    assert.deepEqual(mapNewWolfError({ message: "unknown domain", details: { field: "domain" } }), { field: "domain", message: "unknown domain" });
    assert.deepEqual(mapNewWolfError({ message: "boom" }), { message: "boom" });
  });
  it("defaults to the catalog default among Anthropic models", () => {
    const m = [
      { provider: "openai", id: "g", default: true },
      { provider: "anthropic", id: "a" },
      { provider: "anthropic", id: "b", default: true },
    ] as never;
    assert.equal(defaultModelId(m), "b");
  });
});

describe("New wolf write", () => {
  it("reads the pack etag and sends it as If-Match with the body", async () => {
    const calls: unknown[] = [];
    const api = {
      pack: { get: async () => ({ etag: "pk1" }) },
      wolves: {
        list: async () => ({ items: [], next: null }),
        create: async (...a: unknown[]) => {
          calls.push(a);
          return { wolf: { name: "w1" } };
        },
      },
    };
    function Run() {
      const c = useCreateWolf();
      useEffect(() => void c.run({ name: "w1", machine: "acme", domain: "wolfpack", model: "claude-x" }), []); // eslint-disable-line react-hooks/exhaustive-deps
      return null;
    }
    await mountView(<Run />, { hash: "#/pack", api });
    await tick();
    assert.deepEqual(calls, [[{ body: { name: "w1", machine: "acme", domain: "wolfpack", model: "claude-x" } }, { ifMatch: "pk1" }]]);
  });
  it("success note names the wolf and machine and links to Keys", async () => {
    const m = await mountView(<DoneNote name="w1" machine="acme" />, { hash: "#/pack", api: {} });
    assert.match(text(m.host), /w1 is starting on acme\. It replies once an Anthropic key is set for that machine in Keys\./);
    assert.match(m.host.querySelector("a")!.getAttribute("href") ?? "", /tab=pack&section=keys&machine=acme/);
  });
});
