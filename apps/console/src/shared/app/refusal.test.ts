import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { V1ClientError } from "@wolfpack/client/browser";
import { asClientError } from "../query/hooks";
import { refusalText } from "./refusal";

const hubError = (code: string, message?: string) => Object.assign(new Error(message ?? ""), { code });

describe("refusalText", () => {
  it("shows the hub's own message on a forbidden refusal", () => {
    assert.equal(
      refusalText(hubError("forbidden", "only a console token or an owner device can change the pack")),
      "only a console token or an owner device can change the pack",
    );
  });
  it("says the device isn't marked as the owner's, and the fix, for the hub's owner-only refusals only", () => {
    const fix = "This device isn't marked as yours. On the hub's computer, run wolfpack device ls, then wolfpack device owner <its id>, and reload.";
    for (const message of ["a device-scoped token cannot do this", "only an owner device can do this", "only an owner device can change the pack"]) {
      assert.equal(refusalText(hubError("forbidden", message)), fix);
      // views that read `error.message` themselves get the same words, with the code and status kept
      const e = asClientError(new V1ClientError("forbidden", message, undefined, undefined, 403));
      assert.deepEqual([e.message, e.code, e.status], [fix, "forbidden", 403]);
    }
    for (const message of ["a wolf-scoped token cannot do this", "only an owner device can revoke an owner device"])
      assert.equal(refusalText(hubError("forbidden", message)), message);
  });
  it("falls back to the generic owner text when the hub sent no message", () => {
    assert.equal(refusalText(hubError("forbidden")), "Only the owner can do that. The hub refused it.");
  });
});
