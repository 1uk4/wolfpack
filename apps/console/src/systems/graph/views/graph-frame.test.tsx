/**
 * On a phone the connection banner sits in the flow above the page inside `main`. The graph section is sized to the viewport,
 * so it must give the banner's height back or its bottom edge (and the map buttons) slides under the tab bar.
 */
import { mountView, unmountView } from "../../../testing/mount-view.tsx";
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { GraphFrame } from "./graph-frame.tsx";

describe("graph frame", () => {
  it("subtracts the banner height from the phone height, and takes the viewport minus the banner beside the desktop sidebar", () => {
    const html = renderToStaticMarkup(<GraphFrame>x</GraphFrame>);
    const cls = /<section[^>]*class="([^"]*)"/.exec(html)?.[1] ?? "";
    const phone = cls.split(/\s+/).find((t) => t.startsWith("h-[calc(")) ?? "";
    assert.ok(phone.includes("var(--banner-h"), `section class: ${cls}`);
    const desktop = cls.split(/\s+/).find((t) => t.startsWith("md:h-[calc(")) ?? "";
    assert.ok(desktop.includes("var(--banner-h"), `section class: ${cls}`);
    assert.ok(cls.includes("var(--viewport-h)") && !cls.includes("--dvh"), `section class: ${cls}`);
    assert.ok(!cls.split(/\s+/).includes("md:h-app"), `section class: ${cls}`);
    assert.ok(/--banner-h:0px/.test(html), "banner height defaults to 0 before measuring");
  });

  it("gives back everything above it in the window, not only its offset in the pane", async () => {
    const proto = HTMLElement.prototype as unknown as { getBoundingClientRect: () => { top: number } };
    const real = proto.getBoundingClientRect;
    Object.assign(window, { scrollY: 0 });
    proto.getBoundingClientRect = () => ({ top: 116 });
    try {
      const m = await mountView(<GraphFrame>x</GraphFrame>, { hash: "#/", api: {} });
      assert.equal((m.host.querySelector("section") as HTMLElement).style.getPropertyValue("--banner-h"), "116px");
    } finally {
      unmountView();
      proto.getBoundingClientRect = real;
    }
  });
});
