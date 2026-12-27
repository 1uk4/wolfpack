import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { openPanel, parseSelections, registerPanelProvider, resolveSelected, withSelection } from "./panel-host.ts";

describe("panel host selection", () => {
  it("openPanel refuses outside a provider and for unknown or unavailable panels, and opens an available one with its props (TH-01.11)", () => {
    assert.equal(openPanel("viewer", {}), false);
    const opened: unknown[] = [];
    const off = registerPanelProvider({ available: (id) => id === "viewer", open: (id, props) => void opened.push([id, props]) });
    assert.equal(openPanel("nope"), false);
    assert.equal(openPanel("viewer", { kind: "work" }), true);
    assert.deepEqual(opened, [["viewer", { kind: "work" }]]);
    off();
    assert.equal(openPanel("viewer"), false);
  });

  it("falls back to the first panel when the chosen one is gone", () => {
    assert.equal(resolveSelected("viewer", ["status", "viewer"]), "viewer");
    assert.equal(resolveSelected("viewer", ["status"]), "status");
    assert.equal(resolveSelected(undefined, []), null);
  });

  it("keeps the choice per thread, newest last, capped at 50 threads, ignoring bad storage", () => {
    assert.deepEqual(parseSelections("not json"), {});
    assert.deepEqual(parseSelections('{"a":"viewer","b":3,"c":""}'), { a: "viewer" });
    let s: Record<string, string> = {};
    for (let i = 0; i < 52; i++) s = withSelection(s, `t${i}`, "viewer");
    assert.equal(Object.keys(s).length, 50);
    assert.equal(s["t0"], undefined);
    assert.deepEqual(Object.keys(withSelection({ a: "x", b: "y" }, "a", "z")), ["b", "a"]);
  });
});
