import { describe, expect, it } from "vitest";
import { defaultWolfdCommand } from "../services/supervisor.js";
import { resolveHubdEntry } from "./work-server-process.js";

const has =
  (...present: string[]) =>
  (p: string) =>
    present.includes(p);
const base = { env: {}, here: "/opt/wolfpack-workerd/current", argv1: "/opt/wolfpack-workerd/current/workerd.mjs" };

describe("resolveHubdEntry", () => {
  it("prefers explicit, then the env var, then hubd.mjs beside the bundle, then the server install, then the repo dist", () => {
    const all = has("/opt/wolfpack-workerd/current/hubd.mjs", "/opt/wolfpack/wolfpack/hubd/hubd.mjs", "/repo/packages/hubd/dist/cli/cli.js");
    expect(resolveHubdEntry("/x/h.mjs", { ...base, exists: all })).toBe("/x/h.mjs");
    expect(resolveHubdEntry(undefined, { ...base, env: { WORKERD_HUBD_ENTRY: "/e/h.mjs" }, exists: all })).toBe("/e/h.mjs");
    expect(resolveHubdEntry(undefined, { ...base, exists: all })).toBe("/opt/wolfpack-workerd/current/hubd.mjs");
    expect(resolveHubdEntry(undefined, { ...base, exists: has("/opt/wolfpack/wolfpack/hubd/hubd.mjs", "/repo/packages/hubd/dist/cli/cli.js") })).toBe(
      "/opt/wolfpack/wolfpack/hubd/hubd.mjs",
    );
    expect(
      resolveHubdEntry(undefined, {
        env: {},
        here: "/repo/packages/workerd/dist/adapters",
        argv1: "/repo/node_modules/.bin/x",
        exists: has("/repo/packages/hubd/dist/cli/cli.js"),
      }),
    ).toBe("/repo/packages/hubd/dist/cli/cli.js");
  });

  it("finds hubd/hubd.mjs in the install bundle layout with no env vars", () => {
    expect(resolveHubdEntry(undefined, { ...base, exists: has("/opt/wolfpack-workerd/current/hubd/hubd.mjs") })).toBe(
      "/opt/wolfpack-workerd/current/hubd/hubd.mjs",
    );
  });

  it("throws naming WORKERD_HUBD_ENTRY when no hubd is installed", () => {
    expect(() => resolveHubdEntry(undefined, { ...base, exists: () => false })).toThrow(/needs hubd installed.*WORKERD_HUBD_ENTRY/);
  });
});

describe("defaultWolfdCommand", () => {
  it("uses WORKERD_WOLFD_ENTRY, then wolfd/wolfd.mjs beside the bundle, and throws only when none exists", () => {
    expect(defaultWolfdCommand({ ...base, env: { WORKERD_WOLFD_ENTRY: "/e/wolfd.mjs" }, exists: () => false })[1]).toBe("/e/wolfd.mjs");
    expect(defaultWolfdCommand({ ...base, exists: has("/opt/wolfpack-workerd/current/wolfd/wolfd.mjs") })[1]).toBe(
      "/opt/wolfpack-workerd/current/wolfd/wolfd.mjs",
    );
    expect(() => defaultWolfdCommand({ ...base, exists: () => false })).toThrow(/WORKERD_WOLFD_ENTRY/);
  });
});
