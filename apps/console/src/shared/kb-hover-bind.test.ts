import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { setKbHover } from "./kb-hover.ts";
import { bindKbHover } from "../systems/graph/views/kb-hover-bind.ts";

describe("bindKbHover", () => {
  it("rings the wolf, node and section on the map and focuses the flying topic, and clears on leave and unbind", () => {
    const hl: unknown[] = [];
    const kb: unknown[] = [];
    const off = bindKbHover({ setOverlayHighlight: (h) => void hl.push(h) }, () => ({ setKbFocus: (f) => void kb.push(f) }));
    setKbHover({ wolf: "alpha", target: { kind: "kb-entry", id: "e1", domain: "d" }, topicId: "t1", sectionPath: ["a", "b"] });
    assert.deepEqual(hl.at(-1), { wolf: "alpha", target: { kind: "kb-entry", id: "e1", domain: "d" }, sectionPath: ["a", "b"] });
    assert.deepEqual(kb.at(-1), { topicId: "t1", curator: undefined });
    setKbHover({ curator: true });
    assert.equal(hl.at(-1), null);
    assert.deepEqual(kb.at(-1), { topicId: undefined, curator: true });
    setKbHover(null);
    assert.equal(kb.at(-1), null);
    setKbHover({ curator: true, topicId: "t2" });
    off();
    assert.equal(hl.at(-1), null);
    assert.equal(kb.at(-1), null);
    const n = hl.length;
    setKbHover({ wolf: "x" });
    assert.equal(hl.length, n);
    setKbHover(null);
  });
});
