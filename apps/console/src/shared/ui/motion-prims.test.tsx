/** Seam: shared/ui motion.ts, progress-ring, page-loader, working-shimmer rendered to markup. Misses the actual animation. */
import "../../testing/dom";
import React from "react";
import assert from "node:assert/strict";
import { describe, it, afterEach } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { motionEnabled } from "./motion.ts";
import { ProgressRing } from "./progress-ring.tsx";
import { PageLoader } from "./page-loader.tsx";
import { WorkingShimmer } from "./working-shimmer.tsx";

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
