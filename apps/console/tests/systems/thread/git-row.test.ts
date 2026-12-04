/** Seam: git-label, the header git row's text rules (TH-02.1, TH-02.5). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { gitTreeLabel, middleTruncate } from "../../../src/systems/thread/model/git-label.ts";

describe("git row label", () => {
	it("reads base → branch, and just the branch on a main checkout", () => {
		assert.equal(gitTreeLabel({ base: "wolf/wolf2", branch: "feat/a" }), "wolf/wolf2 → feat/a");
		assert.equal(gitTreeLabel({ branch: "main" }), "main");
	});
	it("keeps names up to 56 characters and elides the middle of longer ones", () => {
		assert.equal(middleTruncate("feat/short"), "feat/short");
		assert.equal(middleTruncate("a".repeat(56)).length, 56);
		assert.equal(middleTruncate("abcdefghij", 5), "ab…ij");
		assert.equal(middleTruncate("abcdefghij", 1), "…");
	});
});
