import { HelperRefusalCodeSchema } from "@wolfpack/protocol";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { reasonText, refusalOf, visible } from "./helper.ts";

describe("helper texts", () => {
  it("shows invisible and direction-changing characters instead of obeying them", () => {
    assert.equal(visible("a\u202eb\u200bc\u0007d\ne"), "a⟨U+202E⟩b⟨U+200B⟩c⟨U+0007⟩d\ne");
  });

  it("leaves ordinary line breaks as they are", () => {
    assert.equal(visible("one\r\ntwo"), "one\ntwo");
  });

  it("has its own text for every refusal the helper or the hub can give", () => {
    assert.deepEqual(
      HelperRefusalCodeSchema.options.filter((c) => refusalOf(c).includes("(code:")),
      [],
    );
  });

  it("reads a code this console does not know yet", () => {
    assert.equal(refusalOf("brand-new"), "The helper did not apply the last change (code: brand-new).");
    assert.equal(reasonText("brand-new"), "Another finding (code: brand-new)");
  });
});
