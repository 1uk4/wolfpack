/** Seam: src/shared/ui/button.tsx, busy-button.tsx, use-busy-action.ts in a linkedom document. Misses visuals. */
import "../../testing/dom";
import React, { act } from "react";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { BusyButton } from "./busy-button.tsx";
import { useBusyAction } from "./use-busy-action.ts";
import { Button, IconButton } from "./button.tsx";

describe("BusyButton", () => {
  it("is disabled, aria-busy and shows a spinner while busy, and plain when idle", () => {
    const busy = renderToStaticMarkup(<BusyButton busy>Save</BusyButton>);
    assert.match(busy, /disabled=""/);
    assert.match(busy, /aria-busy="true"/);
    assert.match(busy, /data-testid="busy-spinner"/);
    const idle = renderToStaticMarkup(<BusyButton busy={false}>Save</BusyButton>);
    assert.doesNotMatch(idle, /\sdisabled=|aria-busy=|busy-spinner/);
  });
  it("a double click runs the action once until it settles", async () => {
    let calls = 0;
    let release!: () => void;
    function Host() {
      const { run, busy } = useBusyAction(() => {
        calls++;
        return new Promise<void>((r) => {
          release = r;
        });
      });
      return (
        <BusyButton busy={busy} onClick={() => run()}>
          Go
        </BusyButton>
      );
    }
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    act(() => root.render(<Host />));
    const btn = () => host.querySelector("button")!;
    await act(async () => {
      btn().click();
      btn().click();
    });
    assert.equal(calls, 1);
    assert.equal(btn().getAttribute("aria-busy"), "true");
    await act(async () => {
      release();
      await Promise.resolve();
    });
    assert.equal(btn().getAttribute("aria-busy"), null);
  });
});

describe("Button", () => {
  it("defaults to type=button and IconButton needs a label and keeps a 44px hit area on a phone", () => {
    assert.match(renderToStaticMarkup(<Button>Ok</Button>), /type="button"/);
    const html = renderToStaticMarkup(
      <IconButton label="Close">
        <span />
      </IconButton>,
    );
    assert.match(html, /aria-label="Close"/);
    assert.match(html, /min-h-\(--hit\)/);
  });
});
