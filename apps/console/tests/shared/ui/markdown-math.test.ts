/** Seam: src/shared/ui/markdown transformMathDelimiters (pure): the spec's literal input/output table. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { transformMathDelimiters as t } from "../../../src/shared/ui/markdown/math.ts";

describe("transformMathDelimiters", () => {
	it("turns inline parens into a dollar span", () => assert.equal(t("\\(x\\)"), "$$x$$"));
	it("turns an own-line bracket into a fenced display block", () => assert.equal(t("\\[x^2\\]"), "$$\nx^2\n$$"));
	it("splits a mid-sentence bracket into its own block", () => assert.equal(t("a \\[x\\] b"), "a \n\n$$\nx\n$$\n\n b"));
	it("keeps a bracket in an indented list item inline", () => assert.equal(t("- item\n  \\[x\\]"), "- item\n  $$x$$"));
	it("leaves currency, escaped delimiters, code and fenced math alone", () => {
		for (const s of ["$5 and $6", "\\\\(x\\\\)", "`\\(x\\)`", "```\n\\[x\\]\n```", "prose \\$5", "$$a \\(b\\) c$$"]) assert.equal(t(s), s);
	});
	it("leaves an unbalanced opener alone and still converts a later pair", () => {
		assert.equal(t("\\[x"), "\\[x");
		assert.equal(t("\\[x and \\(y\\)"), "\\[x and $$y$$");
	});
	it("rewrites an escaped dollar inside a math span", () => assert.equal(t("$x = \\$5$"), "$x = \\text{\\textdollar}5$"));
});
