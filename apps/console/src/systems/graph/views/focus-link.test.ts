/** The graph's `?focus=<node id>` link (the Activity history rows and panel link here): which node it names, and what centring it does. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { focusNode, focusParam, hashWithoutParam } from "./focus-node.ts";

describe("graph focus link", () => {
  it("reads the node id from the hash query, decoded, and nothing when there is none", () => {
    assert.equal(focusParam("#/graph?focus=work%3AAb12"), "work:Ab12");
    assert.equal(focusParam("#/graph?focus=ent%3Aabc&x=1"), "ent:abc");
    assert.equal(focusParam("#/graph"), null);
    assert.equal(focusParam("#/graph?focus="), null);
  });

  it("flies the camera to the node and rings it when it is on the map, and only drops the old label when it is not", () => {
    const calls: unknown[] = [];
    const onMap = new Set(["sec:s1"]);
    const r = {
      nodesOnMap: (ids: readonly string[]) => new Set(ids.filter((i) => onMap.has(i))),
      focusOn: (ids: readonly string[], k: number, animate: boolean) => {
        calls.push(["focus", ids, k, animate]);
        return true;
      },
      setSelectedNode: (id: string | null) => {
        calls.push(["label", id]);
      },
      setOverlayHighlight: (h: unknown) => {
        calls.push(["ring", h]);
      },
    };
    assert.equal(focusNode(r, "sec:s1", true), true);
    assert.deepEqual(calls, [
      ["focus", ["sec:s1"], 3, true],
      ["label", "sec:s1"],
      ["ring", { nodeId: "sec:s1" }],
    ]);
    calls.length = 0;
    assert.equal(focusNode(r, "ent:missing", true), false);
    assert.deepEqual(calls, [["label", null]]);
  });
  it("dropping the focus link keeps the panel tab and other query", () => {
    assert.equal(hashWithoutParam("#/kb?tab=memory&focus=wolf%3Aalpha", "focus"), "#/kb?tab=memory");
    assert.equal(hashWithoutParam("#/kb?focus=x", "focus"), "#/kb");
    assert.equal(hashWithoutParam("#/kb?focusThread=a%2Fb&tab=kb", "focusThread"), "#/kb?tab=kb");
  });
});
