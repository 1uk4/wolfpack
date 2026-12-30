import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { googleScopes, type GoogleChoice as GatewayChoice } from "../../../../../../packages/gateway/src/google/presets.ts";
import { CALENDAR_OPTIONS, canContinue, GMAIL_OPTIONS, type GoogleChoice } from "./google.ts";

const same: [GoogleChoice] extends [GatewayChoice] ? ([GatewayChoice] extends [GoogleChoice] ? true : never) : never = true;

describe("Google choices", () => {
  it("lets through exactly the choices the gateway can ask Google for", () => {
    assert.equal(same, true);
    for (const g of GMAIL_OPTIONS)
      for (const c of CALENDAR_OPTIONS) {
        const choice = { gmail: g.value, calendar: c.value };
        if (canContinue(choice)) assert.ok(googleScopes(choice).length > 0);
        else assert.throws(() => googleScopes(choice), /at least one/);
      }
  });
});
