import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const src = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

test("focusing the docked composer never scrolls the page columns (XJRxsbs)", () => {
  for (const f of ["shared/chat-bar/chat-bar-composer.tsx", "shared/chat-bar/chat-bar.tsx"]) {
    const bare = src(f)
      .split("\n")
      .filter((l) => /\b(el|field)\.focus\(\)/.test(l));
    assert.deepEqual(bare, [], `${f} has a focus() without preventScroll`);
  }
});

test("thread columns that must never scroll use overflow-clip, not overflow-hidden", () => {
  assert.match(src("shared/shell/shell.tsx"), /h-app flex-col overflow-clip/);
  assert.match(src("systems/thread/views/thread-page.tsx"), /flex-1 flex-col overflow-clip"\s+style=\{statusPanel/);
  assert.match(src("systems/thread/views/ask/ask-mounts.tsx"), /flex-col overflow-clip bg-card/);
});
