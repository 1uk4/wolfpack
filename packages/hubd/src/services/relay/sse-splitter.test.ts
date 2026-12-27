import { describe, expect, it } from "vitest";
import { createSseSplitter } from "./sse-splitter.js";

function feed(text: string, sizes: number[]): string[] {
  const s = createSseSplitter();
  const out: string[] = [];
  let i = 0;
  for (let k = 0; i < text.length; k++) {
    const n = sizes[k % sizes.length]!;
    out.push(...s.push(text.slice(i, i + n)));
    i += n;
  }
  return out;
}

describe("createSseSplitter", () => {
  it("returns one event split into 1-16 byte chunks whole", () => {
    const ev = `id: b1:1\nevent: x\ndata: ${"é".repeat(300)}`;
    expect(feed(`${ev}\n\n`, [1, 3, 16, 7, 2])).toEqual([ev]);
  });

  it("finds a delimiter split across chunk boundaries, for \\n\\n and \\r\\n\\r\\n", () => {
    const s = createSseSplitter();
    expect([s.push("a\r"), s.push("\n"), s.push("\r"), s.push("\nb\n"), s.push("\nc")]).toEqual([[], [], [], ["a"], ["b"]]);
    expect(s.pending()).toBe(1);
  });

  it("returns several events from one chunk in order and keeps the unfinished rest", () => {
    const s = createSseSplitter();
    expect(s.push("a\n\nb\r\n\r\nc\n\nd")).toEqual(["a", "b", "c"]);
    expect(s.pending()).toBe(1);
  });

  it("parses a 2 MB event in 1 KB chunks in linear time", () => {
    const ev = "x".repeat(2 * 1024 * 1024);
    const t = Date.now();
    const blocks = feed(`${ev}\n\n`, [1024]);
    expect(blocks).toEqual([ev]);
    expect(Date.now() - t).toBeLessThan(500);
  });
});
