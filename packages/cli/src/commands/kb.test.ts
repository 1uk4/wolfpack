import { describe, expect, it } from "vitest";
import { asLibrarianUser } from "./kb.js";

describe("wolfpack kb remote command", () => {
  it("runs as the librarian's unix user, honouring remote.wolfUserPrefix", () => {
    expect(asLibrarianUser({ remote: { wolfUserPrefix: "w_" } }, "abc", "echo hi")).toBe(`sudo -u w_abc bash -c 'echo hi'`);
    expect(asLibrarianUser({}, "abc", "echo 'x'")).toBe(`sudo -u wolf-abc bash -c 'echo '\\''x'\\'''`);
  });

  it("fails with a clear error when the librarian id is missing, instead of running as the bare prefix", () => {
    expect(() => asLibrarianUser({}, "", "echo hi")).toThrow(/librarian\.id is missing/);
  });
});
