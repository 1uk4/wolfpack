import { describe, expect, it } from "vitest";
import { checkVersionGate, isAuthExempt, parseBearer, parseClientHeader } from "./headers.js";

describe("version gate", () => {
  it("accepts absent headers", () => {
    expect(checkVersionGate({})).toEqual({ ok: true });
    expect(checkVersionGate({ minClientVersion: "2.0.0" })).toEqual({ ok: true });
  });

  it("rejects a mismatched protocol version with 426 version_mismatch", () => {
    expect(checkVersionGate({ protocolVersion: "1" }).ok).toBe(true);
    const r = checkVersionGate({ protocolVersion: "2" });
    expect(r).toMatchObject({ ok: false, code: "version_mismatch" });
    expect(checkVersionGate({ protocolVersion: "x" })).toMatchObject({ ok: false, code: "invalid_request" });
  });

  it("rejects a client below the floor and accepts one at or above it", () => {
    expect(checkVersionGate({ client: "wolfpack-cli/1.2.3", minClientVersion: "1.10.0" })).toMatchObject({ ok: false, code: "version_mismatch" });
    expect(checkVersionGate({ client: "wolfpack-cli/1.10.0", minClientVersion: "1.10.0" }).ok).toBe(true);
    expect(checkVersionGate({ client: "wolfpack-cli/2.0.0-beta.1", minClientVersion: "2.0.0" })).toMatchObject({ ok: false, code: "version_mismatch" });
    expect(checkVersionGate({ client: "wolfpack-cli/1.2.3" }).ok).toBe(true);
  });

  it("rejects a malformed client header with 400 invalid_request", () => {
    for (const bad of ["wolfpack-cli", "wolfpack-cli/1.2", "1cli/1.2.3", "/1.2.3", "a/b/1.2.3", "cli/1.2.3+build", "cli/01.2.3", "cli/1.2.3 extra"]) {
      expect(checkVersionGate({ client: bad }), bad).toMatchObject({ ok: false, code: "invalid_request" });
    }
    expect(parseClientHeader("Wolfpack/1.2.3")).toMatchObject({ name: "Wolfpack" });
    expect(checkVersionGate({ client: "cli/1.2.3-rc.1", minClientVersion: "2.0.0" })).toMatchObject({
      ok: false,
      message: expect.stringContaining("cli 1.2.3-rc.1 is older"),
    });
    expect(parseClientHeader("console/0.1.22-main.6")).toMatchObject({ name: "console", version: { major: 0, minor: 1, patch: 22, pre: "main.6" } });
  });
});

describe("auth rules", () => {
  it("exempts only /healthz and /v1/pair", () => {
    expect(isAuthExempt("/healthz")).toBe(true);
    expect(isAuthExempt("/v1/pair")).toBe(true);
    expect(isAuthExempt("/v1/pair/extra")).toBe(false);
    expect(isAuthExempt("/v1/work")).toBe(false);
  });

  it("reads only Authorization: Bearer", () => {
    expect(parseBearer("Bearer abc.def")).toBe("abc.def");
    expect(parseBearer("Basic abc")).toBeUndefined();
    expect(parseBearer(undefined)).toBeUndefined();
  });
});
