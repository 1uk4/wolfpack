import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { engineVersion } from "./version.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "engine-version-"));
});
afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

const file = (path: string, body: string) => {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  writeFileSync(join(dir, path), body);
};

describe("engineVersion", () => {
  it("returns the pi-durable version the bundle was built with", () => {
    vi.stubGlobal("__WOLFPACK_PI_DURABLE_VERSION__", "9.8.7");
    expect(engineVersion(join(dir, "wolfd.mjs"))).toBe("9.8.7");
  });

  it("is unknown in a bundle without the stamp, never the bundle's own version", () => {
    file("VERSION", "0.2.1500\n");
    file("wolfd/wolfd.mjs", "");
    expect(engineVersion(join(dir, "wolfd", "wolfd.mjs"))).toBe("unknown");
  });

  it("reads the installed package in a source or dev layout", () => {
    file("node_modules/@earendil-works/pi-durable/package.json", JSON.stringify({ name: "@earendil-works/pi-durable", version: "7.7.7", main: "index.js" }));
    file("node_modules/@earendil-works/pi-durable/index.js", "");
    expect(engineVersion(join(dir, "version.js"))).toBe("7.7.7");
  });
});
