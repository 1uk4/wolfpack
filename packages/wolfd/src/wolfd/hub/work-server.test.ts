import { describe, expect, it } from "vitest";
import { resolveHubdEntry } from "./work-server.js";

const has =
  (...present: string[]) =>
  (p: string) =>
    present.includes(p);
const base = { env: {}, here: "/rt/wolfd", argv1: "/rt/wolfd/wolfd.mjs" };

describe("wolfd resolveHubdEntry", () => {
  it("prefers WOLFD_HUBD_ENTRY, then beside the bundle, then one level up, then /opt, then the hubd package", () => {
    const all = has("/rt/wolfd/hubd.mjs", "/rt/hubd.mjs", "/opt/wolfpack/wolfpack/hubd/hubd.mjs", "/repo/packages/hubd/dist/cli/cli.js");
    const repoHere = "/repo/packages/wolfd/dist/wolfd";
    expect(resolveHubdEntry({ ...base, env: { WOLFD_HUBD_ENTRY: "/e/h.mjs" }, exists: all })).toBe("/e/h.mjs");
    expect(resolveHubdEntry({ ...base, exists: all })).toBe("/rt/wolfd/hubd.mjs");
    expect(resolveHubdEntry({ ...base, exists: has("/rt/hubd.mjs", "/opt/wolfpack/wolfpack/hubd/hubd.mjs") })).toBe("/rt/hubd.mjs");
    expect(resolveHubdEntry({ ...base, exists: has("/opt/wolfpack/wolfpack/hubd/hubd.mjs", "/repo/packages/hubd/dist/cli/cli.js") })).toBe(
      "/opt/wolfpack/wolfpack/hubd/hubd.mjs",
    );
    expect(resolveHubdEntry({ env: {}, here: repoHere, argv1: "/x/y", exists: has("/repo/packages/hubd/dist/cli/cli.js") })).toBe(
      "/repo/packages/hubd/dist/cli/cli.js",
    );
  });

  it("finds hubd/hubd.mjs beside wolfd's directory in the install bundle layout with no env vars", () => {
    const at = "/srv/wolfpack/versions/1.2.3";
    expect(resolveHubdEntry({ env: {}, here: `${at}/wolfd`, argv1: `${at}/wolfd/wolfd.mjs`, exists: has(`${at}/hubd/hubd.mjs`) })).toBe(`${at}/hubd/hubd.mjs`);
  });

  it("ignores WORKERD_HUBD_ENTRY", () => {
    expect(() => resolveHubdEntry({ ...base, env: { WORKERD_HUBD_ENTRY: "/w/h.mjs" }, exists: () => false })).toThrow(/WOLFD_HUBD_ENTRY/);
  });

  it("throws a clear error naming WOLFD_HUBD_ENTRY when no hubd is found", () => {
    expect(() => resolveHubdEntry({ ...base, exists: () => false })).toThrow(
      "the sandbox needs hubd to run its work server: set WOLFD_HUBD_ENTRY to hubd.mjs (or packages/hubd/dist/cli/cli.js)",
    );
  });
});
