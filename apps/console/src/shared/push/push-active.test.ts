import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { startActiveBeat } from "./push-active.ts";

describe("active beat", () => {
  it("beats every 20 s only while focused with input in the last 2 minutes, and stops at once on blur", () => {
    let now = 0;
    let focused = true;
    let timer: { at: number; fn: () => void } | null = null;
    const on: Record<string, () => void> = {};
    const sent: number[] = [];
    startActiveBeat(
      {
        now: () => now,
        focused: () => focused,
        setTimer: (fn, ms) => (timer = { at: now + ms, fn }),
        clearTimer: () => (timer = null),
        on: (type, fn) => ((on[type] = fn), () => {}),
      },
      async () => void sent.push(now / 1000),
    );
    const advance = (s: number) => {
      const end = now + s * 1000;
      while (timer && timer.at <= end) {
        const t = timer as { at: number; fn: () => void };
        timer = null;
        now = t.at;
        t.fn();
      }
      now = end;
    };
    advance(60);
    assert.deepEqual(sent, []);
    on["input"]!();
    advance(300);
    assert.deepEqual(sent, [60, 80, 100, 120, 140, 160]);
    sent.length = 0;
    on["input"]!();
    focused = false;
    on["focus"]!();
    advance(60);
    assert.deepEqual(sent, [360]);
  });
});
