/** The render settings hook: a change made before the stored settings arrive is applied to them, not overwritten by them. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
  window: dom.window,
  document: dom.document,
  Element: dom.window.Element,
  HTMLElement: dom.window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
});

const { useRenderSettings } = await import("./use-render-settings.ts");
const { createGraphPrefs } = await import("../api/prefs.ts");

let root: Root | null = null;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = "";
});

describe("useRenderSettings", () => {
  it("a toggle made before the stored settings load is applied to them, not overwritten by them", async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    const data = new Map<string, unknown>([["console.render-settings", { depArrows: true }]]);
    const prefs = createGraphPrefs({
      async read<T>(k: string) {
        await held;
        return { value: (data.get(k) ?? null) as T | null };
      },
      async write(k, v) {
        data.set(k, v);
      },
    });
    let shown = true;
    let change: ReturnType<typeof useRenderSettings>["changeSettings"] | null = null;
    function Probe() {
      const s = useRenderSettings(prefs);
      shown = s.settings.depArrows;
      change = s.changeSettings;
      return <div />;
    }
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<Probe />));
    await act(async () => change!((cur) => ({ ...cur, depArrows: !cur.depArrows })));
    await act(async () => {
      release();
      await new Promise((r) => setTimeout(r, 10));
    });
    assert.equal(shown, false);
    assert.equal((data.get("console.render-settings") as { depArrows: boolean }).depArrows, false);
  });
});
