import { describe, expect, it } from "vitest";
import { FakeMachine } from "./__fixtures__/fake-sys.js";
import { lockInstaller } from "./lock.js";

describe("one installer at a time", () => {
  it("refuses a second run until the first has let go", async () => {
    const sys = new FakeMachine();
    const release = await lockInstaller(sys);
    expect(sys.log).toEqual(["lock /run/wolfpack-helper-install.lock"]);
    await expect(lockInstaller(sys)).rejects.toThrow("Another run of this installer is still going.");
    release();
    await expect(lockInstaller(sys)).resolves.toBeTypeOf("function");
  });
});

describe("the installer's lock file", () => {
  const FILE = "/run/wolfpack-helper-install.lock";

  it("is made for root alone before it is locked, and an existing one is not replaced", async () => {
    const sys = new FakeMachine();
    (await lockInstaller(sys))();
    expect(sys.stat(FILE)).toMatchObject({ kind: "file", uid: 0, mode: 0o600 });
    sys.put(FILE, { mode: 0o600, data: Buffer.from("kept") });
    (await lockInstaller(sys))();
    expect(sys.read(FILE).toString()).toBe("kept");
  });

  it.each([
    ["open to others", { mode: 0o644 }],
    ["someone else's", { mode: 0o600, uid: 1000 }],
    ["a link", { kind: "link", target: "/etc/shadow", mode: 0o600 }],
  ] as const)("is refused, and left there, when it is %s", async (_, node) => {
    const sys = new FakeMachine();
    sys.put(FILE, node);
    await expect(lockInstaller(sys)).rejects.toThrow("is not a file of root's that is closed to others, so nothing was changed.");
    expect(sys.stat(FILE)).toBeDefined();
    expect(sys.log).toEqual([]);
  });
});
