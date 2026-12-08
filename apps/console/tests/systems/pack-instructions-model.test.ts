import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { byteCounter, standardNameError } from "../../src/systems/pack/model/instructions.ts";

describe("workspace instructions rules", () => {
	it("counts UTF-8 bytes against the 64 KB cap", () => {
		assert.equal(byteCounter("é").bytes, 2);
		assert.equal(byteCounter("a".repeat(65536)).over, false);
		assert.equal(byteCounter("a".repeat(65537)).over, true);
		assert.equal(byteCounter("é".repeat(32769)).over, true);
	});
	it("accepts only lower-case standard names that are new", () => {
		assert.equal(standardNameError("verify-ui"), null);
		assert.notEqual(standardNameError("Testing"), null);
		assert.notEqual(standardNameError("-x"), null);
		assert.notEqual(standardNameError("instructions"), null);
		assert.notEqual(standardNameError("git", ["git"]), null);
		assert.notEqual(standardNameError(""), null);
	});
});
