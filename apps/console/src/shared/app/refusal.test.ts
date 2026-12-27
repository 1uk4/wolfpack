import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { refusalText } from "./refusal";

const hubError = (code: string, message?: string) => Object.assign(new Error(message ?? ""), { code });

describe("refusalText", () => {
  it("shows the hub's own message on a forbidden refusal", () => {
    assert.equal(
      refusalText(hubError("forbidden", "only a console token or an owner device can change the pack")),
      "only a console token or an owner device can change the pack",
    );
  });
  it("falls back to the generic owner text when the hub sent no message", () => {
    assert.equal(refusalText(hubError("forbidden")), "Only the owner can do that. The hub refused it.");
  });
});
