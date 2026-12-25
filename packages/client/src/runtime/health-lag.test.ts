import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { machineName, normaliseMachine, readMachineChannel, readMachineMode, stampedVersion, subscriptionFile } from "./health-lag.js";

describe("subscriptionFile", () => {
  it("WOLFPACK_SUBSCRIPTION_FILE wins; a Mac uses ~/.wolfpack/release-channel.json; other hosts use the my-hub path", () => {
    expect(subscriptionFile({ WOLFPACK_SUBSCRIPTION_FILE: " /x/s.json " }, "darwin", "/home/dev")).toBe("/x/s.json");
    expect(subscriptionFile({}, "darwin", "/home/dev")).toBe("/home/dev/.wolfpack/release-channel.json");
    expect(subscriptionFile({ WOLFPACK_HOME: "/data/pack" }, "darwin", "/home/dev")).toBe("/data/pack/release-channel.json");
    const def = "/var/lib/wolfpack-subscription/subscription.json";
    expect(subscriptionFile({}, "linux", "/home/me", () => true)).toBe(def);
    const marker = (p: string) => p.endsWith("/versions");
    expect(subscriptionFile({}, "linux", "/home/me", marker)).toBe("/home/me/.local/share/wolfpack/release-channel.json");
    expect(subscriptionFile({ WOLFPACK_HOME: "/data/pack" }, "linux", "/home/me", marker)).toBe("/data/pack/release-channel.json");
    expect(subscriptionFile({}, "linux", "/home/me", () => false)).toBe(def); // no default dir and no versions/ marker: keep the default
    expect(subscriptionFile({ WOLFPACK_SUBSCRIPTION_FILE: "/x/s.json" }, "linux", "/home/me", marker)).toBe("/x/s.json");
  });
});

describe("normaliseMachine", () => {
  it("lowercases, trims and keeps the first dot-label; rejects anything that is not a hostname label", () => {
    expect(normaliseMachine(" MY-HUB ")).toBe("my-hub");
    expect(normaliseMachine("Example-MacBook.local")).toBe("example-macbook");
    expect(normaliseMachine("sfo.01")).toBe("sfo");
    expect(normaliseMachine("my_box")).toBeUndefined();
    expect(normaliseMachine("  ")).toBeUndefined();
    expect(normaliseMachine(undefined)).toBeUndefined();
    expect(normaliseMachine("a".repeat(64))).toBeUndefined();
  });
});

describe("machineName", () => {
  it("prefers WOLFPACK_MACHINE, else the OS hostname, lowercased with .local dropped", () => {
    expect(machineName({ WOLFPACK_MACHINE: "  MY-HUB " }, () => "ignored")).toBe("my-hub");
    expect(machineName({}, () => "Example-MacBook.local")).toBe("example-macbook");
    expect(machineName({ WOLFPACK_MACHINE: "  " }, () => "Box")).toBe("box");
  });
});

let dir: string;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});
const at = (...p: string[]) => pathToFileURL(join(dir, ...p));

describe("stampedVersion", () => {
  it("prefers the first VERSION stamp that exists over package.json", () => {
    dir = mkdtempSync(join(tmpdir(), "stamp-"));
    mkdirSync(join(dir, "dist"));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ version: "0.1.0" }));
    writeFileSync(join(dir, "VERSION"), "0.1.14+90091017\n");
    expect(stampedVersion([at("dist", "VERSION"), at("VERSION")], at("package.json"))).toBe("0.1.14+90091017");
  });

  it("a runtime-release.json whose sha matches the checkout's HEAD gives the component's release version; a different sha keeps -dev", () => {
    dir = mkdtempSync(join(tmpdir(), "stamp-"));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "@wolfpack/wolfd", version: "0.1.0" }));
    const file = join(dir, "runtime-release.json");
    writeFileSync(file, JSON.stringify({ sha: "a".repeat(40), channel: "main", versions: { console: "0.2.0", wolfd: "0.1.15" } }));
    expect(stampedVersion([at("VERSION")], at("package.json"), { component: "wolfd", releaseFile: file, head: "a".repeat(40) })).toBe("0.1.15");
    expect(stampedVersion([at("VERSION")], at("package.json"), { component: "wolfd", releaseFile: file, head: "b".repeat(40) })).toBe("0.1.0-dev");
    expect(stampedVersion([at("VERSION")], at("package.json"), { component: "wolfd", releaseFile: join(dir, "none.json"), head: "a".repeat(40) })).toBe(
      "0.1.0-dev",
    );
    for (const bad of ["{not json", "null", JSON.stringify({ sha: 5, versions: { wolfd: 7 } }), JSON.stringify({ sha: "a".repeat(40) })]) {
      writeFileSync(file, bad);
      expect(stampedVersion([at("VERSION")], at("package.json"), { component: "wolfd", releaseFile: file, head: "a".repeat(40) })).toBe("0.1.0-dev");
    }
  });

  it("falls back to <package.json version>-dev when nothing is stamped, and undefined when neither is readable", () => {
    dir = mkdtempSync(join(tmpdir(), "stamp-"));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ version: "0.1.0" }));
    writeFileSync(join(dir, "VERSION"), "  \n"); // an empty stamp counts as none
    expect(stampedVersion([at("VERSION")], at("package.json"))).toBe("0.1.0-dev");
    expect(stampedVersion([at("VERSION")], at("missing.json"))).toBeUndefined();
  });
});

describe("readMachineChannel", () => {
  const dir = mkdtempSync(join(tmpdir(), "chan-"));
  const file = (name: string, text: string) => {
    const f = join(dir, name);
    writeFileSync(f, text);
    return f;
  };
  it("reads the channel; a missing file is stable; an unreadable one is undefined", () => {
    expect(readMachineChannel({ WOLFPACK_SUBSCRIPTION_FILE: file("a.json", '{"channel":"main","mode":"auto"}') })).toBe("main");
    expect(readMachineChannel({ WOLFPACK_SUBSCRIPTION_FILE: join(dir, "missing.json") })).toBe("stable");
    expect(readMachineChannel({ WOLFPACK_SUBSCRIPTION_FILE: file("b.json", "{nope") })).toBeUndefined();
    expect(readMachineChannel({ WOLFPACK_SUBSCRIPTION_FILE: dir })).toBeUndefined();
  });
  it("reads the mode; a missing file or a file without a mode is button (manual) and the file is not created", () => {
    expect(readMachineMode({ WOLFPACK_SUBSCRIPTION_FILE: file("c.json", '{"channel":"main","mode":"auto"}') })).toBe("auto");
    expect(readMachineMode({ WOLFPACK_SUBSCRIPTION_FILE: file("d.json", '{"mode":"off"}') })).toBe("off");
    expect(readMachineMode({ WOLFPACK_SUBSCRIPTION_FILE: file("e.json", "{}") })).toBe("button");
    const missing = join(dir, "nope.json");
    expect(readMachineMode({ WOLFPACK_SUBSCRIPTION_FILE: missing })).toBe("button");
    expect(existsSync(missing)).toBe(false);
  });
});
