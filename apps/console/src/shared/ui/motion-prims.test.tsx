/** Seam: shared/ui motion.ts, progress-ring, page-loader, working-shimmer rendered to markup, and the endless ones in a DOM as focus comes and goes. Misses the actual animation. */
import "../../testing/dom";
import React, { act } from "react";
import assert from "node:assert/strict";
import { describe, it, afterEach, mock } from "node:test";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { motionEnabled } from "./motion.ts";
import { ProgressRing } from "./progress-ring.tsx";
import { PageLoader } from "./page-loader.tsx";
import { WorkingShimmer } from "./working-shimmer.tsx";
import { BrailleSpinner } from "./braille-spinner.tsx";

describe("motionEnabled", () => {
  afterEach(() => {
    delete document.documentElement.dataset.motion;
    delete (window as { matchMedia?: unknown }).matchMedia;
  });
  it("the setting overrides the OS flag; the OS flag applies only before the setting loads", () => {
    (window as { matchMedia?: unknown }).matchMedia = () => ({ matches: true });
    assert.equal(motionEnabled(), false); // no setting yet: OS says reduce
    document.documentElement.dataset.motion = "on";
    assert.equal(motionEnabled(), true);
    (window as { matchMedia?: unknown }).matchMedia = () => ({ matches: false });
    document.documentElement.dataset.motion = "off";
    assert.equal(motionEnabled(), false);
  });
});

describe("ProgressRing", () => {
  it("renders nothing at total 0", () => {
    assert.equal(
      renderToStaticMarkup(
        <ProgressRing done={0} total={0}>
          x
        </ProgressRing>,
      ),
      "x",
    );
  });
  it("labels the count and draws the arc as the done fraction", () => {
    const html = renderToStaticMarkup(
      <ProgressRing done={3} total={9} size={44}>
        x
      </ProgressRing>,
    );
    assert.match(html, /role="group"/);
    assert.match(html, /aria-label="3 of 9 tasks done"/);
    assert.match(html, /data-fraction="0\.3333/);
    assert.match(
      renderToStaticMarkup(
        <ProgressRing done={9} total={9}>
          x
        </ProgressRing>,
      ),
      /data-fraction="1"/,
    );
  });
});

describe("PageLoader", () => {
  it("is a status with its label", () => {
    const html = renderToStaticMarkup(<PageLoader label="Loading threads" />);
    assert.match(html, /role="status"/);
    assert.match(html, /aria-label="Loading threads"/);
  });
});

describe("WorkingShimmer", () => {
  it("an idle mark is the full wolf colour, not shaded", () => {
    const html = renderToStaticMarkup(<WorkingShimmer color="#60a5fa" size="inline" working={false} />);
    assert.doesNotMatch(html, /opacity="0\.\d+"/);
    assert.doesNotMatch(html, /data-ws-sweep=""/);
  });
  it("shows the label and the wolf colour", () => {
    const html = renderToStaticMarkup(<WorkingShimmer color="#60a5fa" label="working…" />);
    assert.match(html, /working…/);
    assert.match(html, /#60a5fa/);
  });
});

describe("endless animations", () => {
  it("hold while the window is not in use and carry on when it is", async () => {
    mock.timers.enable({ apis: ["setInterval"] });
    const doc = document as unknown as { hasFocus?: () => boolean };
    const host = document.createElement("div");
    const root = createRoot(host);
    const focus = (on: boolean) =>
      act(async () => {
        doc.hasFocus = () => on;
        window.dispatchEvent(new window.Event(on ? "focus" : "blur"));
      });
    const frame = () => host.querySelector("[data-testid='braille-spinner']")!.textContent;
    const sweep = () => host.querySelector("[data-ws-sweep]")!.getAttribute("style") ?? "";
    const step = () => act(async () => mock.timers.tick(80));
    try {
      await act(async () =>
        root.render(
          <>
            <BrailleSpinner />
            <WorkingShimmer color="#60a5fa" />
          </>,
        ),
      );
      await focus(false);
      const held = frame();
      await step();
      assert.equal(frame(), held);
      assert.match(sweep(), /animation-play-state:\s*paused/);
      await focus(true);
      await step();
      assert.notEqual(frame(), held);
      assert.doesNotMatch(sweep(), /paused/);
    } finally {
      act(() => root.unmount());
      delete doc.hasFocus;
      mock.timers.reset();
    }
  });
});
