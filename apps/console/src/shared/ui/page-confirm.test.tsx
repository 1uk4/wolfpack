/** Seam: ConfirmButton as rendered: what a press, a double click, a blur and a focus move do to the pending ask. */
import { button, mountView, unmountView } from "../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";

const { ConfirmButton } = await import("./page.tsx");

afterEach(unmountView);

/** A pointer click: `detail` is the click count a browser reports (0 is a keyboard activation). */
const press = async (el: Element, detail = 1) => {
  await act(async () => {
    const e = new window.Event("click", { bubbles: true, cancelable: true });
    Object.defineProperty(e, "detail", { value: detail });
    el.dispatchEvent(e);
  });
};
const fire = async (el: Element, type: string, extra: object = {}) => {
  await act(async () => {
    const e = new window.Event(type, { bubbles: true, cancelable: true });
    for (const [k, v] of Object.entries(extra)) Object.defineProperty(e, k, { value: v });
    el.dispatchEvent(e);
  });
};

async function ask() {
  let confirmed = 0;
  const view = await mountView(<ConfirmButton label="Retire" onConfirm={() => void confirmed++} />, { hash: "#/", api: {} });
  await press(button(view.host, /^Retire$/)!, 0);
  return { host: view.host, count: () => confirmed, confirm: () => button(view.host, /^Confirm retire$/) };
}

describe("ConfirmButton", () => {
  it("confirms when the press blurs the focused button with no related target (Safari)", async () => {
    const a = await ask();
    const c = a.confirm()!;
    await fire(c, "pointerdown");
    await fire(c, "mousedown");
    await fire(c, "focusout", { relatedTarget: null });
    assert.ok(a.confirm() === c, "the confirm button is still there");
    await press(c, 0);
    assert.equal(a.count(), 1);
  });

  it("does not confirm on the second click of a double click", async () => {
    const a = await ask();
    await press(a.confirm()!, 2);
    await press(a.confirm()!, 1); // a browser that restarts the count on the new element
    assert.equal(a.count(), 0);
  });

  it("confirms once however often the confirm button is activated", async () => {
    const a = await ask();
    const c = a.confirm()!;
    await act(async () => {
      c.click();
      c.click();
    });
    assert.equal(a.count(), 1);
  });

  it("cancels on a real focus move and on a press elsewhere", async () => {
    const a = await ask();
    await fire(a.confirm()!, "focusout", { relatedTarget: document.body });
    assert.ok(!a.confirm(), "the ask is gone");
    await press(button(a.host, /^Retire$/)!, 0);
    await fire(document.body, "pointerdown");
    assert.ok(!a.confirm(), "the ask is gone");
    assert.equal(a.count(), 0);
  });
});
