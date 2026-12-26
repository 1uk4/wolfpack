import assert from "node:assert/strict";
import { test } from "node:test";
import { V1ClientError } from "@wolfpack/client";
import { friendlyLoadError } from "./friendly-error.ts";
import { loadOf } from "./query/hooks.ts";

test("turns a missing route or schema error into one plain line with no route text or JSON", () => {
  const a = friendlyLoadError({ status: 404, message: "no /v1 route GET /v1/wolves/x/prompts" }, "prompt texts");
  assert.equal(a, "Needs a newer wolf to show prompt texts. Update this machine from Pack.");
  const b = friendlyLoadError({ message: '[{"code":"invalid_type","path":["prompts"]}]' }, "prompt texts");
  assert.equal(b, a);
  assert.equal(friendlyLoadError({ status: 500, message: 'boom {"x":1}' }, "maps"), "Couldn't load maps. Try again in a moment.");
});

test("a forbidden load (the hub's own refusal text) still reads as the friendly owner line", () => {
  const error = new V1ClientError("forbidden", "only an owner device can do this", undefined, undefined, 403);
  const load = loadOf({ data: undefined, error, isLoading: false, isFetching: false, stale: false, updatedAt: null, refresh: async () => {} });
  assert.equal(
    friendlyLoadError(load.status === "error" ? { code: load.code, message: load.message } : null, "the wolves"),
    "Only the owner can see the wolves.",
  );
});
