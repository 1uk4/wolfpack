// Tests the legacy SSH kb passthrough; deleted with the SSH kb in F8.
import { describe, expect, it } from "vitest";
import { asLibrarianUser, remoteExitCode } from "./kb.js";

describe("wolfpack kb remote command", () => {
  it("runs as the librarian's unix user, honouring remote.wolfUserPrefix", () => {
    expect(asLibrarianUser({ remote: { wolfUserPrefix: "w_" } }, "abc", "echo hi")).toBe(`sudo -u w_abc bash -c 'echo hi'`);
    expect(asLibrarianUser({}, "abc", "echo 'x'")).toBe(`sudo -u wolf-abc bash -c 'echo '\\''x'\\'''`);
  });

  it("passes the remote exit code through, and a signal-killed ssh is a failure, not 0", () => {
    expect(remoteExitCode(2, null)).toBe(2);
    expect(remoteExitCode(0, null)).toBe(0);
    expect(remoteExitCode(null, "SIGTERM")).toBe(1);
  });

  it("fails with a clear error when the librarian id is missing, instead of running as the bare prefix", () => {
    expect(() => asLibrarianUser({}, "", "echo hi")).toThrow(/librarian\.id is missing/);
  });
});
