/** Seam: the three markdown pre-passes agree on fences: a closing fence has no info string, so ```js inside an open fence stays code. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { escapeRawHtml } from "../../../src/shared/ui/markdown/escape-html.ts";
import { transformMathDelimiters } from "../../../src/shared/ui/markdown/math.ts";
import { linkifyWorkIds } from "../../../src/shared/ui/markdown/work-id-link.ts";

const open = "```\n```js\n";
describe("fence scanning in the markdown pre-passes", () => {
	it("keeps math inside a fence that an info-string line does not close", () => {
		const s = `${open}\\[x\\]\n\`\`\``;
		assert.equal(transformMathDelimiters(s), s);
	});
	it("keeps raw tags inside such a fence", () => {
		const s = `${open}<div>\n\`\`\``;
		assert.equal(escapeRawHtml(s), s);
	});
	it("keeps work ids inside such a fence", () => {
		const s = `${open}work-wolfpack-cEg92qS\n\`\`\``;
		assert.equal(linkifyWorkIds(s), s);
	});
	it("still processes text after a properly closed fence", () => {
		assert.equal(transformMathDelimiters("```\ncode\n```\n\\(x\\)"), "```\ncode\n```\n$$x$$");
	});
});
