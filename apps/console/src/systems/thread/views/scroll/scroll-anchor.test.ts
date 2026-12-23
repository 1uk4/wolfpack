import assert from "node:assert/strict";
import { test } from "node:test";
import { keepHeaderTop, shouldFollow } from "./scroll-anchor";

// A transcript of 3000px in a 800px view; a block header sits at content y=2500; the toggle adds 600px below it.
const view = { scrollTop: 2200, clientHeight: 800, scrollHeight: 3000 };
const headerAt = (scrollTop: number) => 2500 - scrollTop;

test("a toggle at the bottom keeps the header where it was instead of jumping down", () => {
  const before = headerAt(view.scrollTop); // 300
  const next = keepHeaderTop({ scrollTop: view.scrollTop, headerTop: before }, headerAt(view.scrollTop));
  assert.equal(next, 2200);
  assert.equal(headerAt(next), before);
  assert.equal(shouldFollow({ wasAtBottom: true, userToggle: true }), false);
});

test("a toggle mid-transcript keeps the header offset when layout above it shifts", () => {
  // 100px of content above the header appeared (header now 100px lower at the same scrollTop)
  const next = keepHeaderTop({ scrollTop: 1000, headerTop: 400 }, 500);
  assert.equal(next, 1100);
});

test("the header returns to its old offset even when the view scrolled between the click and the fix", () => {
  // header at 300px; the view was moved 45px down (a smooth follow already under way), so the header now reads 255px
  const now = 2245;
  const next = keepHeaderTop({ scrollTop: 2200, headerTop: 300 }, headerAt(now), now);
  assert.equal(headerAt(next), 300);
});

test("new content follows only when the reader was at the bottom", () => {
  assert.equal(shouldFollow({ wasAtBottom: true, userToggle: false }), true);
  assert.equal(shouldFollow({ wasAtBottom: false, userToggle: false }), false);
});
