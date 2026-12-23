/** The live overlay keeps the frame loop alive while wolves float (the idle drift), so live motion does not die at rest. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { LiveOverlay, liveSettingsOf } from "./live-overlay.ts";

test("with motion on and a wolf on the map the overlay keeps asking for frames; with live off it asks for none", () => {
  const o = new LiveOverlay(() => {});
  o.configure(liveSettingsOf({ live: { enabled: true, motion: "on" } }));
  o.dispatch({ type: "roster", wolves: ["beta"], now: Date.now() });
  assert.equal(o.needsFrames(performance.now()), true);
  o.configure(liveSettingsOf({ live: { enabled: false, motion: "on" } }));
  assert.equal(o.needsFrames(performance.now()), false);
});

test("Motion off stops the overlay needing frames; on keeps animating even when the OS asks for reduced motion", () => {
  const g = globalThis as { window?: unknown };
  const prev = g.window;
  g.window = { matchMedia: () => ({ matches: true }) }; // OS reduce-motion = true
  try {
    const o = new LiveOverlay(() => {});
    o.configure(liveSettingsOf({ live: { enabled: true, motion: "on" } }));
    o.dispatch({ type: "roster", wolves: ["beta"], now: Date.now() });
    assert.equal(o.needsFrames(performance.now()), true);
    o.configure(liveSettingsOf({ live: { enabled: true, motion: "off" } }));
    assert.equal(o.needsFrames(performance.now()), false);
  } finally {
    g.window = prev;
  }
});

test("a hidden tab asks for no frames", () => {
  const o = new LiveOverlay(() => {});
  o.configure(liveSettingsOf({ live: { enabled: true, motion: "on" } }));
  o.dispatch({ type: "roster", wolves: ["beta"], now: Date.now() });
  const g = globalThis as { document?: unknown };
  const prev = g.document;
  g.document = { hidden: true, addEventListener() {}, removeEventListener() {} };
  try {
    assert.equal(o.needsFrames(performance.now()), false);
  } finally {
    g.document = prev;
  }
});
