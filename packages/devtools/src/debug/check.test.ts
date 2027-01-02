import { describe, expect, it, vi } from "vitest";
// @ts-expect-error plain .mjs script
import { check } from "./check.mjs";

describe("hard conditions", () => {
  it("are refused on a stack this process did not make, before any of them runs", async () => {
    const fault = { name: "fault-x", start: vi.fn(), applied: () => undefined };
    const elsewhere = { console: "http://127.0.0.1:1", pairUrl: "http://127.0.0.1:1/#/pair", hubUrl: "http://127.0.0.1:1" };
    await expect(check(elsewhere, { words: 1, messages: 1, queued: 0, recording: true, faults: [fault], tokensPerSecond: 40 })).rejects.toThrow(
      "only the throwaway stack",
    );
    expect(fault.start).not.toHaveBeenCalled();
  });
});
