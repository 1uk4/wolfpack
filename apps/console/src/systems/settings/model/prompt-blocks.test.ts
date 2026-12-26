/** The prompt viewer's blocks: one per graph node, source in words, flow from the edges, first graph wins. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildPromptBlocks } from "./prompt-blocks.ts";

const node = (id: string, title: string, ids: string[]) => ({ id, title, host: "wolf", marker: "read-only", ids });
const graph = (title: string, nodes: unknown[], edges: Array<{ from: string; to: string }>) => ({ key: "system", title, nodes, edges }) as never;

describe("prompt blocks", () => {
  it("describes each node's source and its place in the graph", () => {
    const blocks = buildPromptBlocks(
      [graph("System prompt", [node("a", "Header", ["a"]), node("b", "Identity", ["b"])], [{ from: "a", to: "b" }])],
      [
        { id: "a", label: "Header", text: "H", source: "default", file: "x.md" },
        { id: "b", label: "Identity", text: "I", source: "override" },
      ],
    );
    assert.deepEqual(
      blocks.map((b) => b.id),
      ["a", "b"],
    );
    assert.equal(blocks[0]!.source, "Built in (x.md)");
    assert.equal(blocks[1]!.source, "Edited for this wolf");
    assert.equal(blocks[1]!.flow, "Step 2 of 2 in System prompt. After: Header.");
    assert.deepEqual(blocks[0]!.texts, [{ label: "Header", text: "H" }]);
  });
  it("keeps the first graph's block for a repeated id and says when a node has no prompt", () => {
    const blocks = buildPromptBlocks(
      [graph("One", [node("a", "A1", [])], []), graph("Two", [node("a", "A2", ["a"])], [])],
      [{ id: "a", label: "A", text: "t" }],
    );
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0]!.title, "A1");
    assert.equal(blocks[0]!.source, "No prompt of its own");
  });
});
