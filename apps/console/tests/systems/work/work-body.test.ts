import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { stripHtmlComments, tidyWorkBody } from "../../../src/systems/work/model/work-body.ts";

describe("stripHtmlComments", () => {
	it("removes comment markers and keeps the text around them", () => {
		assert.equal(stripHtmlComments("- first line <!-- src:note-1234 -->\n- second"), "- first line \n- second");
	});
});

describe("tidyWorkBody", () => {
	it("drops the Record section, since the Record is shown on its own", () => {
		const md = "## Goal\nShip it.\n\n## Record\n- did a thing\n- did another\n\n## Notes\nKeep this.\n";
		assert.equal(tidyWorkBody(md), "## Goal\nShip it.\n\n## Notes\nKeep this.\n");
	});

	it("hides headings whose section is empty", () => {
		const md = "## Goal\nShip it.\n\n## Plan\n\n## Notes\n\n";
		assert.equal(tidyWorkBody(md), "## Goal\nShip it.\n");
	});

	it("strips HTML comments from the body", () => {
		assert.equal(tidyWorkBody("## Goal\nShip it. <!-- src:note-9 -->\n"), "## Goal\nShip it. \n");
	});

	it("keeps a heading that only has subsections", () => {
		const md = "## Plan\n### Step one\nDo it.\n";
		assert.equal(tidyWorkBody(md), md);
	});
});
