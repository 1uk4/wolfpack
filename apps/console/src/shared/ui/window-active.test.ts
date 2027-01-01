/** Seam: shared/ui window-active's subscribe + windowActive, as focus and input come and go. Misses real browser focus across iframes. */
import "../../testing/dom";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { subscribeWindowActive, windowActive } from "./window-active.ts";

const doc = document as unknown as { hasFocus?: () => boolean };
const send = (type: string) => window.dispatchEvent(new window.Event(type));

describe("window in use", () => {
  let focused = true;
  let told: boolean[] = [];
  let stop = () => {};
  beforeEach(() => {
    mock.timers.enable({ apis: ["setInterval"] });
    focused = true;
    told = [];
    doc.hasFocus = () => focused;
    stop = subscribeWindowActive(() => told.push(windowActive()));
  });
  afterEach(() => {
    stop();
    delete doc.hasFocus;
    mock.timers.reset();
  });

  it("notices within a second that focus came back without an event (to an iframe inside the window)", async () => {
    focused = false;
    assert.equal(windowActive(), false);
    await Promise.resolve();
    focused = true;
    mock.timers.tick(1000);
    assert.deepEqual(told, [false, true]);
  });

  it("counts input as use where the page never reports focus, until the next blur", () => {
    focused = false;
    send("blur");
    for (const type of ["pointerdown", "keydown", "touchstart"]) {
      told = [];
      send(type);
      assert.deepEqual(told, [true], type);
      assert.equal(windowActive(), true, type);
      send("blur");
      assert.equal(windowActive(), false, type);
    }
  });

  it("does not count the wheel as use: an unfocused window gets it, and no blur follows", () => {
    focused = false;
    send("blur");
    send("wheel");
    assert.equal(windowActive(), false);
  });

  it("tells every subscriber of a change first seen by a read, after the read", async () => {
    const other: boolean[] = [];
    const stopOther = subscribeWindowActive(() => other.push(windowActive()));
    focused = false; // an app switch out of an iframe: no event on this window
    assert.equal(windowActive(), false);
    assert.deepEqual(told, []); // never inside the read: it happens during a React render
    await Promise.resolve();
    stopOther();
    assert.deepEqual([told, other], [[false], [false]]);
  });
});
