/** Seam: useViewportVars and useTopOffset against a fake visual viewport, with the numbers measured in the installed iPhone app. */
import { mountView, unmountView } from "../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { act } from "react";

const { useViewportVars } = await import("./use-viewport-vars.ts");
const { useTopOffset } = await import("../panes/use-top-offset.ts");

const root = document.documentElement;
const vv = Object.assign(document.createElement("i"), { height: 932, offsetTop: 0, scale: 1 });
const phone = { matches: true };
const mq = Object.defineProperty(document.createElement("i"), "matches", { get: () => phone.matches });
const saved = new Map<string, PropertyDescriptor | undefined>();
const put = (target: object, name: string, value: unknown) => {
  saved.set(name, Object.getOwnPropertyDescriptor(target, name));
  Object.defineProperty(target, name, { configurable: true, writable: true, value });
};

const Vars = () => {
  useViewportVars();
  return null;
};
const panKeyboard = () => {
  Object.assign(vv, { height: 519, offsetTop: 354 });
  Object.assign(window, { innerHeight: 519 });
  vv.dispatchEvent(new Event("resize"));
};

beforeEach(() => {
  Object.assign(vv, { height: 932, offsetTop: 0 });
  phone.matches = true;
  put(window, "visualViewport", vv);
  put(window, "matchMedia", () => mq);
  put(window, "innerHeight", 932);
  put(window, "scrollY", 0);
  put(root, "clientHeight", 873);
});
afterEach(async () => {
  await unmountView();
  for (const [name, was] of saved) {
    const target = name === "clientHeight" ? root : window;
    if (was) Object.defineProperty(target, name, was);
    else Reflect.deleteProperty(target, name);
  }
  saved.clear();
});

describe("useViewportVars", () => {
  it("marks the keyboard while iOS has panned to a low field, and clears it when it closes", async () => {
    await mountView(<Vars />, { hash: "#/", api: {} });
    assert.equal(root.hasAttribute("data-keyboard"), false);
    await act(async () => panKeyboard());
    assert.equal(root.hasAttribute("data-keyboard"), true);
    assert.equal(root.style.getPropertyValue("--wp-vvh"), "519px");
    assert.equal(root.style.getPropertyValue("--wp-vvt"), "354px");
    await act(async () => {
      Object.assign(vv, { height: 932, offsetTop: 0 });
      Object.assign(window, { innerHeight: 932 });
      vv.dispatchEvent(new Event("resize"));
    });
    assert.equal(root.hasAttribute("data-keyboard"), false);
    assert.equal(root.style.getPropertyValue("--wp-vvh"), "");
  });

  it("clears the mark when the window grows past the phone width", async () => {
    await mountView(<Vars />, { hash: "#/", api: {} });
    await act(async () => panKeyboard());
    await act(async () => {
      phone.matches = false;
      mq.dispatchEvent(new Event("change"));
    });
    assert.equal(root.hasAttribute("data-keyboard"), false);
  });
});

describe("useTopOffset", () => {
  it("ignores the window scroll iOS adds behind a fixed shell", async (t) => {
    let top = -1;
    const Page = () => {
      const [ref, value] = useTopOffset(true);
      top = value;
      return (
        <div data-wp-shell style={{ position: "fixed" }} ref={(el) => void (el && (el.getBoundingClientRect = () => ({ top: 0 }) as DOMRect))}>
          <section
            ref={(el) => {
              if (el) el.getBoundingClientRect = () => ({ top: 162 }) as DOMRect;
              ref(el);
            }}
          />
        </div>
      );
    };
    Object.assign(window, { scrollY: 413 });
    const styles = globalThis.getComputedStyle;
    globalThis.getComputedStyle = ((el: HTMLElement) => el.style) as unknown as typeof styles;
    t.after(() => void (globalThis.getComputedStyle = styles));
    await mountView(<Page />, { hash: "#/", api: {} });
    assert.equal(top, 162);
  });
});
