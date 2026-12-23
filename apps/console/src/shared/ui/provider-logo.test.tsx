import { mountView, unmountView } from "../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

const { ProviderLogo } = await import("./provider-logo.tsx");

afterEach(unmountView);

describe("provider logo", () => {
  it("draws a currentColor svg for a provider with a logo and the generic glyph for one without", async () => {
    const m = await mountView(
      <div>
        <ProviderLogo provider="anthropic" size={20} />
        <ProviderLogo provider="some-plugin" />
      </div>,
      { hash: "#/", api: {} },
    );
    const known = m.host.querySelector("[data-provider-logo=anthropic]");
    assert.equal(known?.getAttribute("fill"), "currentColor");
    assert.equal(known?.getAttribute("width"), "20");
    assert.equal(known?.getAttribute("aria-hidden"), "true");
    const generic = m.host.querySelector("[data-provider-logo=generic]");
    assert.equal(generic?.getAttribute("aria-hidden"), "true");
    assert.equal(m.host.querySelector("[data-provider-logo=some-plugin]"), null);
  });
});
