import { describe, expect, it } from "vitest";
import { pickAdapter, systemdSystemAdapter, systemdUserAdapter } from "./adapters.js";

describe("pickAdapter", () => {
  const userMgr = (p: string) => p === "/run/user/1000/systemd";
  it("a system unit run as User=workerd (INVOCATION_ID, no user manager) gets the system adapter, never systemd-user", () => {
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

describe("systemdSystemAdapter", () => {
  const a = systemdSystemAdapter(
    async () => ({ code: 0, stdout: "active\n" }),
    () => ["beta", "alpha", "../x"],
  );
  it("restarts hubd first, then every wolfd@ unit, workerd-wolves last, one blocking restart after another", () => {
    const units = a.unitsFor("/opt/wolfpack");
    expect(units).toEqual(["hubd.service", "wolfd@beta.service", "wolfd@alpha.service", "workerd-wolves.service"]); // a bad wolf name is dropped
    // each restart is preceded by reset-failed: a crash-looping new version's unit would otherwise refuse the restart onto the old one (start limit)
    expect(a.restartCommands(units).map((c) => c.args.join(" "))).toEqual([
      "--no-ask-password reset-failed hubd.service",
      "--no-ask-password restart hubd.service",
      "--no-ask-password reset-failed wolfd@beta.service",
      "--no-ask-password restart wolfd@beta.service",
      "--no-ask-password reset-failed wolfd@alpha.service",
      "--no-ask-password restart wolfd@alpha.service",
      "--no-ask-password reset-failed workerd-wolves.service",
      "--no-ask-password restart workerd-wolves.service",
    ]);
  });
  it("probes the system manager (no --user) for the watchdog", () => {
    expect(a.probe.kind).toBe("systemd-system");
  });
});

describe("systemd user restart", () => {
  it("clears a start-limit failure before restarting, so a rollback can restart a crash-looped unit", () => {
    expect(
      systemdUserAdapter()
        .restartCommands(["a.service", "b.service"])
        .map((c) => c.args.join(" ")),
    ).toEqual(["--user reset-failed a.service", "--user --no-block restart a.service", "--user reset-failed b.service", "--user --no-block restart b.service"]);
  });
});
