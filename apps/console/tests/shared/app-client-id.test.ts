import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseClientHeader } from "@wolfpack/protocol";
import { consoleClientId } from "../../src/shared/app/client-id.ts";

describe("console client id", () => {
	it("is a name/semver the SDK accepts, with the build's version when given", () => {
		assert.equal(consoleClientId("0.3.4"), "wolfpack-console/0.3.4");
		assert.ok(parseClientHeader(consoleClientId("0.3.4")));
	});

	it("falls back to 0.0.0 when the version is missing or not semver", () => {
		assert.equal(consoleClientId(undefined), "wolfpack-console/0.0.0");
		assert.equal(consoleClientId("not a version"), "wolfpack-console/0.0.0");
	});
});
