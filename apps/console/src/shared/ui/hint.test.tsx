import { mountView, tick, unmountView } from "../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";

const { Hint } = await import("./hint.tsx");

afterEach(unmountView);

describe("hint", () => {
  it("on focus the tip is portalled under document.body on the popover layer, outside the control's wrapper", async () => {
    const m = await mountView(
      <Hint label="Save it">
        <button type="button">x</button>
      </Hint>,
      { hash: "#/", api: {} },
    );
    assert.equal(document.body.querySelector('[role="tooltip"]'), null);
    await act(async () => {
      (m.host.querySelector("button") as HTMLElement).dispatchEvent(
        new (globalThis.window as unknown as { Event: typeof Event }).Event("focusin", { bubbles: true }),
      );
      await tick();
    });
    const tip = document.body.querySelector('[role="tooltip"]') as HTMLElement;
    assert.equal(tip.textContent, "Save it");
    assert.equal(m.host.contains(tip), false);
    assert.match(tip.className, /\bz-55\b/);
  });
});
