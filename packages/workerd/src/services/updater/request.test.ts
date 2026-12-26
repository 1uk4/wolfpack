import { describe, expect, it } from "vitest";
import { parseUpdateRequest } from "./request.js";

describe("parseUpdateRequest", () => {
  it("accepts exactly channel, force and clearFailed", () => {
    expect(parseUpdateRequest('{"channel":"main","force":true,"clearFailed":false}')).toEqual({
      ok: true,
      request: { channel: "main", force: true, clearFailed: false },
    });
  });
  it("rejects extra fields (a url or a command), bad values and non-objects", () => {
    for (const bad of [
      '{"channel":"stable","force":false,"clearFailed":false,"url":"http://x"}',
      '{"channel":"nightly","force":false,"clearFailed":false}',
      '{"channel":"stable","force":"yes","clearFailed":false}',
      '{"channel":"stable","force":false}',
      "[]",
      "nope",
    ])
      expect(parseUpdateRequest(bad).ok).toBe(false);
  });
});
