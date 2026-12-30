import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { googleConnectionUrl, parseGoogleUrl, type GoogleChoice as WireChoice } from "@wolfpack/protocol";
import { CALENDAR_OPTIONS, canContinue, GMAIL_OPTIONS, type GoogleChoice } from "./google.ts";

const same: [GoogleChoice] extends [WireChoice] ? ([WireChoice] extends [GoogleChoice] ? true : never) : never = true;

describe("Google choices", () => {
  it("lets through exactly the choices a connection address can carry", () => {
    assert.equal(same, true);
    for (const g of GMAIL_OPTIONS)
      for (const c of CALENDAR_OPTIONS) {
        const choice = { gmail: g.value, calendar: c.value };
        assert.equal(parseGoogleUrl(googleConnectionUrl(choice)) !== undefined, canContinue(choice));
      }
  });
});
