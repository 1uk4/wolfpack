import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { GraphView } from "../../../src/systems/graph/views/GraphView.tsx";
import { DEFAULT_RENDER_SETTINGS } from "../../../src/systems/graph/model/render-settings.ts";
import { EMPTY_GROUPS } from "../../../src/systems/graph/model/groups.ts";

const graph = { nodes: [{ id: "dom:a", kind: "domain" as const, label: "a", depth: 0 as const }], edges: [], layers: { archivedWork: false, denTopics: false }, domain: null, domains: [], generated: "2026-01-01T00:00:00Z" };
const base = { graph, settings: DEFAULT_RENDER_SETTINGS, changeSettings: () => {}, groups: EMPTY_GROUPS, stored: null, commitPositions: () => {}, commitCamera: () => {}, onOpen: () => {} };

describe("GraphView with a docked panel", () => {
	it("shows the pop-up card for a selected node on its own, and none when the page docks the selection", () => {
		assert.match(renderToStaticMarkup(<GraphView {...base} selectedId="dom:a" />), /data-testid="graph-pane"/);
		assert.doesNotMatch(renderToStaticMarkup(<GraphView {...base} selectedId="dom:a" docked onSelect={() => {}} />), /data-testid="graph-pane"/);
	});
});
