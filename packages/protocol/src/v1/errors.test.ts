import { describe, expect, it } from "vitest";
import { cliExitCode, V1_ERROR_STATUS, V1ErrorEnvelopeSchema, v1ErrorStatus } from "./errors.js";

describe("v1 errors", () => {
  it("maps codes to the statuses in design 06 §1", () => {
    expect(v1ErrorStatus("unauthenticated")).toBe(401);
    expect(v1ErrorStatus("gate_required")).toBe(403);
    expect(v1ErrorStatus("assignee_busy")).toBe(409);
    expect(v1ErrorStatus("precondition_failed")).toBe(412);
    expect(v1ErrorStatus("not_ready")).toBe(422);
    expect(v1ErrorStatus("idempotency_mismatch")).toBe(422);
    expect(v1ErrorStatus("version_mismatch")).toBe(426);
    expect(v1ErrorStatus("machine_offline")).toBe(503);
    expect(v1ErrorStatus("machine_timeout")).toBe(504);
    expect(v1ErrorStatus("thread_closed")).toBe(409);
    expect(Object.keys(V1_ERROR_STATUS)).not.toContain("stale_revision");
    expect(Object.keys(V1_ERROR_STATUS)).not.toContain("unauthorized");
  });

  it("maps codes to the CLI exit codes in design 07 §2", () => {
    expect(cliExitCode("machine_offline")).toBe(8);
    expect(cliExitCode("version_mismatch")).toBe(9);
    expect(cliExitCode("precondition_failed")).toBe(5);
    expect(cliExitCode("not_found")).toBe(3);
    expect(cliExitCode("rate_limited")).toBe(1);
  });

  it("accepts the envelope shape and rejects extra keys or a missing requestId", () => {
    const ok = { error: { code: "not_found", message: "no such item", requestId: "r1" } };
    expect(V1ErrorEnvelopeSchema.safeParse(ok).success).toBe(true);
    expect(V1ErrorEnvelopeSchema.safeParse({ error: { code: "not_found", message: "x" } }).success).toBe(false);
    expect(V1ErrorEnvelopeSchema.safeParse({ error: { ...ok.error, extra: 1 } }).success).toBe(false);
    expect(V1ErrorEnvelopeSchema.safeParse({ error: { ...ok.error, code: "unauthorized" } }).success).toBe(false);
  });
});
