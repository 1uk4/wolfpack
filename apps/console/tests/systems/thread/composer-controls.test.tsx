/** Seam: src/systems/thread/views/ComposerControls: the tier picker with the catalog's model as a hint. */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

const { ComposerControls } = await import("../../../src/systems/thread/views/ComposerControls.tsx");
const { createThreadSettings } = await import("../../../src/systems/thread/model/thread-settings.ts");

describe("ComposerControls tier picker", () => {
	it("hints the catalog's default model on the main tier", () => {
		const settings = createThreadSettings({ tier: "main", autoShip: false }, async () => {});
		const models = [{ provider: "anthropic", id: "m1", label: "Sonnet X", kind: "chat" as const, codingChat: true }, { provider: "anthropic", id: "m2", label: "Opus Y", kind: "chat" as const, codingChat: true, default: true }];
		const html = renderToStaticMarkup(<ComposerControls settings={settings} models={models} />);
		assert.match(html, /<option[^>]*value="main"[^>]*>main · Opus Y<\/option>/);
		assert.match(html, /<option[^>]*value="smart"[^>]*>smart<\/option>/);
	});
});
