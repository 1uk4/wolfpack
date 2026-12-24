import { describe, expect, it } from "vitest";
import { pickAdapter } from "./adapters.js";

describe("pickAdapter", () => {
  const userMgr = (p: string) => p === "/run/user/1000/systemd";
  it("a system unit run as User=workerd (INVOCATION_ID, no user manager) gets the system stub, never systemd-user", () => {
    expect(pickAdapter({ INVOCATION_ID: "abc" }, "linux", 998, () => false)?.kind).toBe("systemd-system");
    expect(pickAdapter({ INVOCATION_ID: "abc", XDG_RUNTIME_DIR: "/run/user/998" }, "linux", 998, () => false)?.kind).toBe("systemd-system");
  });
  it("a unit of a systemd --user manager gets systemd-user", () => {
    expect(pickAdapter({ INVOCATION_ID: "abc", XDG_RUNTIME_DIR: "/run/user/1000" }, "linux", 1000, userMgr, () => true)?.kind).toBe("systemd-user");
  });
  it("a hand-run workerd (no INVOCATION_ID) or a session without the user unit gets no user adapter", () => {
    const env = { XDG_RUNTIME_DIR: "/run/user/1000" };
    expect(pickAdapter(env, "linux", 1000, userMgr, () => true)).toBeUndefined();
    expect(pickAdapter({ ...env, INVOCATION_ID: "abc" }, "linux", 1000, userMgr, () => false)?.kind).not.toBe("systemd-user");
    expect(pickAdapter({ ...env, INVOCATION_ID: "abc" }, "linux", 1000, userMgr, () => true)?.kind).toBe("systemd-user");
  });
  it("a Mac gets launchd and an unmanaged Linux process gets nothing", () => {
    expect(pickAdapter({}, "darwin", 501)?.kind).toBe("launchd");
    expect(pickAdapter({}, "linux", 1000, () => false)).toBeUndefined();
  });
});
