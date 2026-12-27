/**
 * The canvas must leave the parent's layout alone. The renderer sets canvas.width/height (the backing store, CSS px × dpr);
 * a canvas that sizes itself from the parent (`h-full`) under a parent with no definite height takes that attribute size as its
 * own, the parent grows, the renderer resizes the store again: the page grew to 10700px. An absolutely placed canvas is out of flow.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { GraphView } from "../views/graph-view.tsx";
import { DEFAULT_RENDER_SETTINGS } from "./render-settings.ts";
import { EMPTY_GROUPS } from "./groups.ts";

const graph = {
  nodes: [{ id: "dom:a", kind: "domain" as const, label: "a", depth: 0 as const }],
  edges: [],
  layers: { archivedWork: false, denTopics: false },
  domain: null,
  domains: [],
  generated: "2026-01-01T00:00:00Z",
};

describe("graph view layout", () => {
  it("places the canvas out of flow so its backing-store size never reaches the parent", () => {
    const html = renderToStaticMarkup(
      <GraphView
        graph={graph}
        settings={DEFAULT_RENDER_SETTINGS}
        changeSettings={() => {}}
        groups={EMPTY_GROUPS}
        stored={null}
        commitPositions={() => {}}
        commitCamera={() => {}}
        onOpen={() => {}}
      />,
    );
    const cls = /<canvas[^>]*class="([^"]*)"/.exec(html)?.[1] ?? "";
    const tokens = cls.split(/\s+/);
    assert.ok(tokens.includes("absolute") && tokens.includes("inset-0"), `canvas class: ${cls}`);
    assert.ok(!tokens.includes("h-full"), `canvas class: ${cls}`);
  });
});
