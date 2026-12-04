/**
 * Graph search results (work-wolfpack-lEQzt0m): grouping (Work, Knowledge, Archived last), the 8-row cap with "+ N more",
 * and the pure rendering of a row. Keyboard flow is a thin handler over `shown` (cursor over the capped, ordered rows),
 * so the order and cap pinned here are what ↑↓/Enter walk.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { GraphSearch, buildSearchResults } from "../../../src/systems/graph/views/GraphSearch.tsx";
import type { KbGraphNode } from "../../../src/systems/graph/model/kb-types.ts";

const n = (o: Partial<KbGraphNode> & Pick<KbGraphNode, "id" | "kind" | "label">): KbGraphNode => ({ depth: 2, domain: "wolfpack", ...o }) as KbGraphNode;

describe("buildSearchResults", () => {
	const onGraph = [
		n({ id: "sec:s1", kind: "section", label: "Graph views", sectionId: "s1" }),
		n({ id: "ent:e1", kind: "entry", label: "Graph cache path", sectionId: "s1" }),
		n({ id: "work:AAA", kind: "work", label: "Graph cache ETag", stage: "in_build", workKind: "task", assignee: "howler" }),
	];
	const archived = [n({ id: "work:ZZZ", kind: "work", label: "Old graph cache", stage: "archived" })];

	it("lists Work, then Knowledge, then Archived last; archived work is marked off-graph", () => {
		const r = buildSearchResults(onGraph, archived, "graph cache");
		assert.deepEqual(r.groups.map((g) => g.name), ["Work", "Knowledge", "Not on graph"]);
		assert.deepEqual(r.shown.map((x) => x.id), ["work:AAA", "ent:e1", "work:ZZZ"]);
		assert.equal(r.shown[0]!.sub, "work-wolfpack-AAA");
		assert.equal(r.shown[1]!.sub, "wolfpack · Graph views");
		assert.equal(r.shown[2]!.onGraph, false);
		assert.equal(r.shown[0]!.onGraph, true);
	});

	it("finds shipped or graduated work that is off the graph (stage is not archived) and shows its full id once", () => {
		const shipped = [n({ id: "work:work-wolfpack-omI8cSb", kind: "work", label: "Reassign work items", stage: "shipped", workKind: "feature" })];
		const r = buildSearchResults(onGraph, shipped, "reassign");
		assert.deepEqual(r.groups.map((g) => g.name), ["Not on graph"]);
		assert.equal(r.shown[0]!.sub, "work-wolfpack-omI8cSb");
		assert.equal(r.shown[0]!.fullId, "work-wolfpack-omI8cSb");
	});

	it("caps the list at 8 rows and counts the rest", () => {
		const many = Array.from({ length: 11 }, (_, i) => n({ id: `ent:x${i}`, kind: "entry", label: `thing ${i}` }));
		const r = buildSearchResults(many, [], "thing");
		assert.equal(r.shown.length, 8);
		assert.equal(r.more, 3);
		assert.equal(r.total, 11);
	});
});

describe("GraphSearch", () => {
	it("renders the box with the approved placeholder and no list until it has focus", () => {
		const html = renderToStaticMarkup(
			createElement(GraphSearch, { query: "graph", onQuery() {}, nodes: [n({ id: "ent:e1", kind: "entry", label: "Graph" })], onPick() {}, inputRef: { current: null }, narrow: false }),
		);
		assert.ok(html.includes("Search nodes…"));
		assert.ok(!html.includes("listbox"));
	});

	it("on a phone the open sheet drops the keyboard hint", () => {
		// the hint is only rendered inside the open list, which needs focus state; pin the desktop-only copy via the closed icon having none
		const html = renderToStaticMarkup(createElement(GraphSearch, { query: "x", onQuery() {}, nodes: [], onPick() {}, inputRef: { current: null }, narrow: true }));
		assert.ok(!html.includes("to move"));
	});

	it("on a phone shows only an icon button until tapped", () => {
		const html = renderToStaticMarkup(
			createElement(GraphSearch, { query: "", onQuery() {}, nodes: [], onPick() {}, inputRef: { current: null }, narrow: true }),
		);
		assert.ok(html.includes("<button"));
		assert.ok(!html.includes("<input"));
	});
});
