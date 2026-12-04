/**
 * Seam: the Knowledge body renderer (KbMarkdown) to static HTML. Rules from the parity checklist KB-02.4 to KB-02.6.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

const { KbMarkdown } = await import("../../src/systems/knowledge/views/markdown.tsx");

const render = (md: string) => renderToStaticMarkup(<KbMarkdown text={md} />);

describe("Knowledge body markdown", () => {
	it("gives each heading the slug id that [[x#Heading]] links use, and none to a punctuation-only heading", () => {
		const html = render("## Where It Goes\n\n### API (v2)\n\n## ???\n\ntext");
		assert.match(html, /<h2[^>]* id="where-it-goes"/);
		assert.match(html, /<h3[^>]* id="api-v2"/);
		assert.doesNotMatch(html, /<h2[^>]* id=""/);
		assert.equal((html.match(/<h2[ >]/g) ?? []).length, 2);
	});

	it("renders lists with markers and tables, which the plain paragraph stand-in could not", () => {
		const html = render("- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |");
		assert.match(html, /<ul[^>]*>\s*<li[^>]*>one/);
		assert.match(html, /<table/);
	});
});
