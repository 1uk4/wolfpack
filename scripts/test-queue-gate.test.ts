import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs helper, no types
import { queueGateError } from "./test-queue-gate.mjs";

describe("test queue gate", () => {
  it("refuses an agent shell that skipped the queue", () => {
    expect(queueGateError({ WOLFPACK_AGENT_RUN: "1" })).toMatch(/outside the test queue is refused/);
    expect(queueGateError({ PI_SUBAGENT_AGENT: "worker" })).toMatch(/wolfpack run test/);
  });
  it("allows queued runs, the bypass, and non-agent shells", () => {
    expect(queueGateError({ WOLFPACK_AGENT_RUN: "1", WOLFPACK_TEST_QUEUED: "1" })).toBeUndefined();
    expect(queueGateError({ WOLFPACK_AGENT_RUN: "1", WOLFPACK_TEST_BYPASS: "1" })).toBeUndefined();
    expect(queueGateError({})).toBeUndefined();
  });
});
