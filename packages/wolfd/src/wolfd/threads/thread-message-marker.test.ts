import { describe, expect, it } from "vitest";
import { parseThreadMessageMarker, withThreadMessageMarker } from "./thread-message-marker.js";

describe("thread-message marker", () => {
  it("ends the text with a blank line and the exact marker line", () => {
    expect(withThreadMessageMarker("hello", { from: "home", to: "work-wolfpack-oCmHGvz" })).toBe(
      "hello\n\n[thread-message from=home to=work-wolfpack-oCmHGvz]",
    );
  });

  it("round-trips, with and without the fallback flag", () => {
    const a = withThreadMessageMarker("Report from work-wolfpack-oCmHGvz: done", { from: "work-wolfpack-oCmHGvz", to: "home", fallback: "opener-gone" });
    expect(a.endsWith("[thread-message from=work-wolfpack-oCmHGvz to=home fallback=opener-gone]")).toBe(true);
    expect(parseThreadMessageMarker(a)).toEqual({ from: "work-wolfpack-oCmHGvz", to: "home", fallback: "opener-gone" });
    expect(parseThreadMessageMarker(withThreadMessageMarker("x", { from: "home", to: "work-wolfpack-oCmHGvz" }))).toEqual({
      from: "home",
      to: "work-wolfpack-oCmHGvz",
    });
  });

  it("ignores a marker that is not the last line, or text typed inline", () => {
    expect(parseThreadMessageMarker("[thread-message from=home to=a]\n\nmore")).toBeUndefined();
    expect(parseThreadMessageMarker("see [thread-message from=home to=a]")).toBeUndefined();
    expect(parseThreadMessageMarker("plain")).toBeUndefined();
  });
});
