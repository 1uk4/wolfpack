/** The graph settings panel (GR-16): the simple sections up front, Live activity only while Live is on, and the Advanced Live tuning. */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { GraphSettingsPanel } from "../../../src/systems/graph/views/GraphSettingsPanel.tsx";
import { DEFAULT_RENDER_SETTINGS } from "../../../src/systems/graph/model/render-settings.ts";

const render = (live: boolean) =>
	renderToStaticMarkup(
		<GraphSettingsPanel settings={{ ...DEFAULT_RENDER_SETTINGS, live: { ...DEFAULT_RENDER_SETTINGS.live, enabled: live } }} changeSettings={() => {}} domains={[{ name: "acme", label: "Acme" }]} />,
	);

describe("GraphSettingsPanel", () => {
	it("shows Show, Layout and Advanced, and the Live activity card only while Live is on", () => {
		const on = render(true);
		for (const t of ["Spread", "Soft regions", "Board", "Labels", "Live activity", "Advanced", "Live map motion"]) assert.ok(on.includes(t), t);
		assert.ok(on.includes("Acme"));
		assert.ok(!render(false).includes("Live activity"));
	});

	it("mounts the Groups editor only when groups are supplied (GR-14)", () => {
		const bare = renderToStaticMarkup(<GraphSettingsPanel settings={DEFAULT_RENDER_SETTINGS} changeSettings={() => {}} />);
		const withGroups = renderToStaticMarkup(
			<GraphSettingsPanel settings={DEFAULT_RENDER_SETTINGS} changeSettings={() => {}} groups={{ groups: [] }} changeGroups={() => {}} domains={[{ name: "acme", label: "Acme" }]} />,
		);
		assert.ok(!bare.includes("Create group"));
		assert.ok(withGroups.includes('aria-label="Create group"'));
	});
});
