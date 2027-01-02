/** Seam: src/shared/shell/viewport-shell.ts (phone shell size above the on-screen keyboard). */
import assert from "node:assert/strict";
import { test } from "node:test";
import { keyboardShellHeight, keyboardShellTop, layoutHeight } from "./viewport-shell.ts";

test("keyboardShellHeight shrinks the shell only for an open keyboard, not a small or stale viewport gap", () => {
  assert.equal(keyboardShellHeight({ height: 500.4 }, 852), 500); // keyboard open
  assert.equal(keyboardShellHeight({ height: 740 }, 852), null); // 112px short: stale/chrome, use 100dvh
  assert.equal(keyboardShellHeight({ height: 852 }, 852), null);
  assert.equal(keyboardShellHeight(null, 852), null);
});

test("keyboardShellTop follows the visual viewport's pan offset only while the keyboard is open", () => {
  assert.equal(keyboardShellTop({ height: 500, offsetTop: 120.4 }, 852), 120); // iOS panned the page: the fixed shell moves down with it
  assert.equal(keyboardShellTop({ height: 500, offsetTop: 0 }, 852), 0);
  assert.equal(keyboardShellTop({ height: 800, offsetTop: 30 }, 852), 0); // no keyboard: stay pinned to the top
  assert.equal(keyboardShellTop(null, 852), 0);
});

test("the keyboard is still seen when iOS pans to a low field and shrinks innerHeight with the visual viewport", () => {
  const vv = { height: 519, offsetTop: 354 };
  const full = layoutHeight(519, 873);
  assert.equal(keyboardShellHeight(vv, full), 519);
  assert.equal(keyboardShellTop(vv, full), 354);
});

test("layoutHeight ignores the root height while pinch zoomed, so zoom is not taken for a keyboard", () => {
  assert.equal(keyboardShellHeight({ height: 466 }, layoutHeight(466, 873, 2)), null);
});
