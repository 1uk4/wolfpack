/** Seam: the thread overlay shell (TH-01.12): an opaque dialog with a close button that owns Esc, innermost first. In a DOM. */
import React, { act, useState } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
  window: dom.window,
  document: dom.document,
  IS_REACT_ACT_ENVIRONMENT: true,
  getComputedStyle: () => ({ getPropertyValue: () => "" }),
});

const { OverlayShell } = await import("./overlay-shell.tsx");

let root: Root | null = null;
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.innerHTML = "";
});

const esc = () => {
  const e = new dom.window.Event("keydown", { bubbles: true });
  Object.assign(e, { key: "Escape" });
  document.dispatchEvent(e);
};

function Stack(): React.ReactNode {
  const [inner, setInner] = useState(true);
  const [outer, setOuter] = useState(true);
  return outer ? (
    <OverlayShell label="Outer" testId="outer" closeTestId="outer-close" header={(c) => c} onClose={() => setOuter(false)}>
      <p>outer body</p>
      {inner && (
        <OverlayShell label="Inner" testId="inner" closeTestId="inner-close" onClose={() => setInner(false)}>
          <p>inner body</p>
        </OverlayShell>
      )}
    </OverlayShell>
  ) : null;
}

describe("overlay-shell", () => {
  it("closes the innermost overlay on each Esc and the close button closes its own", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(<Stack />);
    });
    assert.ok(document.querySelector("[data-testid='inner']"));
    await act(async () => {
      esc();
    });
    assert.equal(document.querySelector("[data-testid='inner']"), null);
    assert.ok(document.querySelector("[data-testid='outer']"));
    await act(async () => {
      (document.querySelector("[data-testid='outer-close']") as HTMLElement).click();
    });
    assert.equal(document.querySelector("[data-testid='outer']"), null);
  });
});
