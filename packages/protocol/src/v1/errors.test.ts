import { describe, expect, it } from "vitest";
import { cliExitCode, v1ErrorEnvelope, v1ErrorEnvelopeOf, V1_ERROR_STATUS, V1ErrorEnvelopeSchema, v1ErrorStatus } from "./errors.js";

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

  it("builds the envelope with the code's own status; a daemon HttpError code maps to its v1 code and keeps the old name in details.reason", () => {
    expect(v1ErrorEnvelope("not_ready", "2 tasks open", "r1")).toEqual({
      status: 422,
      body: { error: { code: "not_ready", message: "2 tasks open", requestId: "r1" } },
    });
    expect(v1ErrorEnvelopeOf("memory_busy", "a promote is running", "r2", { kind: "promote" })).toEqual({
      status: 409,
      body: { error: { code: "busy", message: "a promote is running", details: { kind: "promote", reason: "memory_busy" }, requestId: "r2" } },
    });
    expect(v1ErrorEnvelopeOf("unauthorized", "no token", "r3")).toMatchObject({ status: 401, body: { error: { code: "unauthenticated" } } });
    expect(V1ErrorEnvelopeSchema.safeParse(v1ErrorEnvelopeOf("request_forbidden", "m", "r4").body).success).toBe(true);
  });
});
