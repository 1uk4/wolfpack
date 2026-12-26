import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script
import { buildVersionsJson, bundleFileName, bundleVersion, engineVersionDefine } from "./install/bundle-versions.mjs";
import { compareVersions } from "@wolfpack/client/runtime";

describe("bundleVersion", () => {
  it("orders across releases and channels with compareVersions", () => {
    const a = bundleVersion({ releaseVersion: "0.2.0", commitCount: 1496, channel: "stable" });
    const b = bundleVersion({ releaseVersion: "0.2.0", commitCount: 1500, channel: "stable" });
    const m = bundleVersion({ releaseVersion: "0.2.0", commitCount: 1500, channel: "main" });
    expect([a, b, m]).toEqual(["0.2.1496", "0.2.1500", "0.2.1500-main.1"]);
    expect(compareVersions(a, b)).toBe(-1);
    expect(compareVersions(m, b)).toBe(-1);
    expect(compareVersions(m, a)).toBe(1);
  });
});

describe("bundleVersion across channels", () => {
  it("orders a main build of commit X below the stable release that merges X and above older stable releases", () => {
    const older = bundleVersion({ releaseVersion: "0.2.0", commitCount: 1490, channel: "stable" });
    const mainX = bundleVersion({ releaseVersion: "0.2.0", commitCount: 1500, channel: "main" });
    const stableMergingX = bundleVersion({ releaseVersion: "0.2.0", commitCount: 1503, channel: "stable" });
    expect(compareVersions(mainX, older)).toBe(1);
    expect(compareVersions(mainX, stableMergingX)).toBe(-1);
  });
});

describe("bundleFileName", () => {
  it("sanitises the version the same way for builder and manifest", () => {
    expect(bundleFileName("0.2.1500-main.1")).toBe("wolfpack-bundle-0.2.1500-main.1.tar.gz");
    expect(bundleFileName("a/b c")).toBe("wolfpack-bundle-a_b_c.tar.gz");
  });
});

describe("buildVersionsJson", () => {
  const base = { channel: "main", version: "0.2.9-main.1", ref: "wolf/1uk4", sha: "abc", builtAt: "t" };
  it("takes tag versions first, package.json otherwise, and refuses a missing component", () => {
    const pkg = { cli: "0.1.0", workerd: "0.1.0", wolfd: "0.1.0", hubd: "0.1.0", console: "0.3.4" };
    const v = buildVersionsJson({ ...base, resolved: { workerd: "0.1.9-main.2", hubd: null, wolfd: null, console: null }, pkg });
    expect(v).toEqual({ schema: 1, ...base, components: { cli: "0.1.0", workerd: "0.1.9-main.2", wolfd: "0.1.0", hubd: "0.1.0", console: "0.3.4" } });
    expect(() => buildVersionsJson({ ...base, resolved: {}, pkg: { ...pkg, cli: "" } })).toThrow(/cli/);
  });
});

describe("engineVersionDefine", () => {
  it("stamps the pi-durable version into the bundle and refuses to build without one", () => {
    expect(engineVersionDefine("1.4.0")).toEqual({ __WOLFPACK_PI_DURABLE_VERSION__: '"1.4.0"' });
    expect(() => engineVersionDefine("unknown")).toThrow(/pi-durable version/);
  });
});
