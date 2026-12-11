import assert from "node:assert/strict";
import { test } from "node:test";
import { friendlyLoadError } from "../src/shared/friendly-error.ts";

test("turns a missing route or schema error into one plain line with no route text or JSON", () => {
	const a = friendlyLoadError({ status: 404, message: "no /v1 route GET /v1/wolves/x/prompts" }, "prompt texts");
	assert.equal(a, "Needs a newer wolf to show prompt texts. Update this machine from Pack.");
	const b = friendlyLoadError({ message: '[{"code":"invalid_type","path":["prompts"]}]' }, "prompt texts");
	assert.equal(b, a);
	assert.equal(friendlyLoadError({ status: 500, message: "boom {\"x\":1}" }, "maps"), "Couldn't load maps. Try again in a moment.");
});
