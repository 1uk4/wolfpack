import { describe, expect, it } from "vitest";
import { parseProc, parsePs } from "./proc-tag.js";

describe("process tag parsing", () => {
  it("reads WOLFPACK tags from a Mac ps line and ignores untagged lines", () => {
    const out = [
      "  101   100 01:02:03  97.5 node -e loop PATH=/bin WOLFPACK_OWNER=t1/main WOLFPACK_CMD=abc123 WOLFPACK_KEEP=1 HOME=/x",
      "  102   100       00:05   0.0 vim file",
    ].join("\n");
    expect(parsePs(out)).toEqual([{ pid: 101, pgid: 100, owner: "t1/main", cmdId: "abc123", keep: true, cpu: 97.5, elapsedS: 3723, command: "node -e loop PATH=/bin" }]);
  });

  it("reads a Linux /proc process (pgid, cpu, elapsed, tags)", () => {
    const stat = "42 (node (x)) R 1 77 77 0 -1 0 0 0 0 0 500 100 0 0 20 0 1 0 1000 0 0";
    const p = parseProc(42, "A=b\0WOLFPACK_OWNER=t/sub\0WOLFPACK_CMD=zz\0", stat, "node\0-e\0x\0", 20);
    expect(p).toEqual({ pid: 42, pgid: 77, owner: "t/sub", cmdId: "zz", keep: false, cpu: 60, elapsedS: 10, command: "node -e x" });
  });
});
