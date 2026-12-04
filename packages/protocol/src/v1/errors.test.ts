import { describe, expect, it } from "vitest";
import { cliExitCode, toV1ErrorBody, V1_ERROR_STATUS, V1ErrorEnvelopeSchema, v1ErrorStatus } from "./errors.js";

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

  it("turns any legacy error body into a v1 envelope with the v1 status (decision 0106)", () => {
    const flat = toV1ErrorBody(409, { code: "memory_busy", message: "a promote is running", retryable: true, details: { kind: "promote" } }, "r1");
    expect(flat).toEqual({ status: 409, body: { error: { code: "busy", message: "a promote is running", details: { kind: "promote", reason: "memory_busy" }, requestId: "r1" } } });
    expect(toV1ErrorBody(401, { code: "unauthorized", message: "no token", retryable: false }, "r2").body.error.code).toBe("unauthenticated");
    expect(toV1ErrorBody(409, { code: "not_ready", message: "2 tasks open", retryable: false }, "r3").status).toBe(422);
    expect(toV1ErrorBody(409, { error: "changed since queued", code: "conflict", details: { etag: "1.2" } }, "r4").body.error).toEqual({ code: "conflict", message: "changed since queued", details: { etag: "1.2" }, requestId: "r4" });
    expect(toV1ErrorBody(503, { code: "engine_error", message: "wolf is offline", retryable: true }, "r5")).toMatchObject({ status: 503, body: { error: { code: "machine_offline" } } });
    expect(toV1ErrorBody(502, { code: "engine_error", message: "worker failed", retryable: true }, "r6")).toMatchObject({ status: 502, body: { error: { code: "engine_error" } } });
    expect(toV1ErrorBody(404, "<html>", "r7").body.error).toEqual({ code: "not_found", message: "HTTP 404", requestId: "r7" });
    expect(V1ErrorEnvelopeSchema.safeParse(flat.body).success).toBe(true);
  });

  it("keeps the incoming status for an unknown code and picks the generic code for it", () => {
    expect(toV1ErrorBody(500, { code: "weird", message: "m" }, "r")).toMatchObject({ status: 500, body: { error: { code: "engine_error" } } });
    expect(toV1ErrorBody(409, { code: "weird", message: "m" }, "r")).toMatchObject({ status: 409, body: { error: { code: "conflict" } } });
    expect(toV1ErrorBody(418, { code: "weird", message: "m" }, "r")).toMatchObject({ status: 418, body: { error: { code: "invalid_request" } } });
  });
});
