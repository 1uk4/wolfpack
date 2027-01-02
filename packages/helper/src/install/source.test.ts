import { describe, expect, it } from "vitest";
import { FakeMachine, SOURCE } from "./__fixtures__/fake-sys.js";
import { stageVersion } from "./source.js";

const machine = () => {
  const sys = new FakeMachine();
  sys.mkdir("/usr/local/lib/wolfpack-helper/versions", 0o755);
  sys.mkdir("/var/lib/wolfpack-helper-install", 0o700);
  return { sys, sum: sys.release("one") };
};

const versions = (sys: FakeMachine) => sys.list("/usr/local/lib/wolfpack-helper/versions");

describe("taking the install files", () => {
  it("makes a version from a root-only folder that matches the typed checksum", () => {
    const { sys, sum } = machine();
    const version = stageVersion(sys, SOURCE, sum.toUpperCase())();
    expect(versions(sys)).toEqual([version]);
    expect(sys.read(`/usr/local/lib/wolfpack-helper/versions/${version}/helper.mjs`).toString()).toBe("# helper.mjs one\n");
  });

  it.each([
    ["a file a wolf owns", (sys: FakeMachine) => (sys.files.get(`${SOURCE}/helper.mjs`)!.uid = 1001)],
    ["a folder above that others can write", (sys: FakeMachine) => (sys.files.get("/root")!.mode = 0o1777)],
    ["a link", (sys: FakeMachine) => sys.put(`${SOURCE}/install.mjs`, { kind: "link", target: "/root/elsewhere" })],
  ])("refuses %s", (_what, spoil) => {
    const { sys, sum } = machine();
    spoil(sys);
    expect(() => stageVersion(sys, SOURCE, sum)).toThrow("can be changed by someone other than root");
    expect(versions(sys)).toEqual([]);
  });

  it("refuses a folder holding a file the list does not name", () => {
    const { sys, sum } = machine();
    sys.put(`${SOURCE}/node-v0-linux-x64.tar.gz`, { data: Buffer.from("other") });
    expect(() => stageVersion(sys, SOURCE, sum)).toThrow("node-v0-linux-x64.tar.gz is not in the checksum list");
    expect(versions(sys)).toEqual([]);
  });

  it("refuses a checksum that is not the list's", () => {
    const { sys } = machine();
    expect(() => stageVersion(sys, SOURCE, "0".repeat(64))).toThrow("does not match");
    expect(versions(sys)).toEqual([]);
  });

  it("refuses a file changed after the list was made", () => {
    const { sys, sum } = machine();
    sys.put(`${SOURCE}/install.mjs`, { data: Buffer.from("other") });
    expect(() => stageVersion(sys, SOURCE, sum)).toThrow("install.mjs is not the file in the checksum list");
    expect(versions(sys)).toEqual([]);
  });
});
