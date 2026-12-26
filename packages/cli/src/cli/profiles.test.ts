import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { removeProfile, resolveProfile, saveProfile, setDefaultProfile } from "./profiles.js";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "wp-prof-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe("resolveProfile", () => {
  it("falls back to the implicit local profile on loopback 3142 when nothing is configured", () => {
    expect(resolveProfile(home, {})).toEqual({ name: "local", hub: "http://127.0.0.1:3142", workspace: undefined });
  });

  it("orders --hub over --profile over the default over local", () => {
    saveProfile(home, "remote", { hub: "https://hub.example.test", workspace: "ws1" });
    saveProfile(home, "other", { hub: "https://other.example.test" });
    setDefaultProfile(home, "other");
    expect(resolveProfile(home, {}).hub).toBe("https://other.example.test");
    expect(resolveProfile(home, { profile: "remote" })).toEqual({ name: "remote", hub: "https://hub.example.test", workspace: "ws1" });
    expect(resolveProfile(home, { profile: "remote", hub: "https://flag.example.test" })).toMatchObject({ name: undefined, hub: "https://flag.example.test" });
  });

  it("rejects an unknown profile name", () => {
    expect(() => resolveProfile(home, { profile: "nope" })).toThrow(/unknown profile "nope"/);
  });

  it("lets a saved profile override local, and removing it brings local back", () => {
    saveProfile(home, "local", { hub: "http://127.0.0.1:9999" });
    expect(resolveProfile(home, {}).hub).toBe("http://127.0.0.1:9999");
    removeProfile(home, "local");
    expect(resolveProfile(home, {}).hub).toBe("http://127.0.0.1:3142");
  });

  it("writes cli.yaml with no token field", () => {
    saveProfile(home, "remote", { hub: "https://hub.example.test" });
    expect(readFileSync(join(home, ".wolfpack", "cli.yaml"), "utf8")).toBe("profiles:\n  remote:\n    hub: https://hub.example.test\n");
  });
});
