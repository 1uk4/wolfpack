import type { PresenceResponse } from "@wolfpack/protocol";
import { describe, expect, it } from "vitest";
import { buildUpdatesView, normalizeVersion } from "./update-view.js";

const entry = (kind: string, id: string, extra: object = {}) => ({ machine: "m", kind, id, ...extra });
const mf = (v: string) => ({ version: v, tag: null, sha: "a", publishedAt: "t", notesUrl: "https://x" });
const manifest = {
  schema: 2 as const,
  generatedAt: "t",
  components: { hubd: mf("0.2.0-main.7"), workerd: mf("0.2.0-main.7"), wolfd: mf("0.2.0-main.7"), console: mf("0.2.0-main.7"), cli: mf("0.1.0") },
};

describe("buildUpdatesView per-component rows", () => {
  it("emits workerd, wolfd per wolf, console and cli rows per machine, compared with the manifest, versions normalised", () => {
    const presence = {
      hub: { machine: "hub", entry: entry("hubd", "hub", { version: "0.2.0-main.7", channel: "main" }) },
      wolves: [],
      consoles: [],
      machines: [
        {
          id: "server-1",
          machine: "server-1",
          link: "online",
          at: 1,
          ageS: 1,
          versions: {},
          entries: [
            entry("workerd", "server-1", { version: "0.2.0-main.7", channel: "main", components: { cli: "0.1.0", console: "0.2.0-main.7" } }),
            entry("wolfd", "alpha", { version: "0.2.0-main.4", channel: "main" }),
          ],
        },
        {
          id: "thinkpad",
          machine: "thinkpad",
          link: "online",
          at: 1,
          ageS: 1,
          versions: {},
          entries: [entry("workerd", "thinkpad", { version: "console/v0.2.0-main.4", channel: "stable" })],
        },
      ],
    } as unknown as PresenceResponse;
    const v = buildUpdatesView({ presence, manifests: { main: { manifest }, stable: { manifest } }, commands: () => ["update.run"] });
    const row = (name: string, machine: string) => v.components.find((r) => r.name === name && r.machine === machine);
    expect(row("wolfd/alpha", "server-1")).toMatchObject({ current: "0.2.0-main.4", available: "0.2.0-main.7" });
    expect(row("workerd", "server-1")).toMatchObject({ current: "0.2.0-main.7", available: null });
    expect(row("console", "server-1")).toMatchObject({ current: "0.2.0-main.7", available: null });
    expect(row("cli", "server-1")).toMatchObject({ current: "0.1.0", available: null });
    expect(row("workerd", "thinkpad")).toMatchObject({ current: "0.2.0-main.4", available: "0.2.0-main.7", commands: ["update.run"] });
    expect(v.outdated).toBe(true);
  });

  it("handles the live main.7 shape: hubd plus 3 old workerds without components, one reporting console/v0.2.0-main.4", () => {
    const m = (id: string, version: string, channel: "main" | "stable", extra: object[] = []) => ({
      id,
      machine: id,
      link: "online",
      at: 1,
      ageS: 1,
      versions: {},
      entries: [entry("workerd", id, { version, channel }), ...extra],
    });
    const presence = {
      hub: { machine: "server-1", entry: entry("hubd", "hub", { version: "0.2.0-main.7", channel: "main" }) },
      wolves: [],
      consoles: [],
      machines: [
        m("server-1", "0.2.0-main.7", "main", [entry("wolfd", "alpha", { version: "0.2.0-main.4", channel: "main" })]),
        m("mac", "0.2.0-main.7", "main"),
        m("thinkpad", "console/v0.2.0-main.4", "stable"),
      ],
    } as unknown as PresenceResponse;
    const v = buildUpdatesView({ presence, manifests: { main: { manifest }, stable: { manifest } }, commands: () => [] });
    expect(v.components.map((r) => [r.name, r.machine, r.current, r.available])).toEqual([
      ["hubd", null, "0.2.0-main.7", null],
      ["workerd", "server-1", "0.2.0-main.7", null],
      ["wolfd/alpha", "server-1", "0.2.0-main.4", "0.2.0-main.7"],
      ["workerd", "mac", "0.2.0-main.7", null],
      ["workerd", "thinkpad", "0.2.0-main.4", "0.2.0-main.7"],
    ]);
  });

  it("compares a wolfd row with its own channel, not the workerd's", () => {
    const stableManifest = { ...manifest, components: { ...manifest.components, wolfd: mf("0.1.9") } };
    const presence = {
      hub: { machine: "hub", entry: entry("hubd", "hub", { version: "0.2.0-main.7", channel: "main" }) },
      wolves: [],
      consoles: [],
      machines: [
        {
          id: "mac",
          machine: "mac",
          link: "online",
          at: 1,
          ageS: 1,
          versions: {},
          entries: [
            entry("workerd", "mac", { version: "0.1.9", channel: "stable" }),
            entry("wolfd", "beta", { version: "0.2.0-main.4", channel: "main" }),
            entry("wolfd", "old", { version: "0.1.0" }),
          ],
        },
      ],
    } as unknown as PresenceResponse;
    const v = buildUpdatesView({ presence, manifests: { main: { manifest }, stable: { manifest: stableManifest } }, commands: () => [] });
    const row = (n: string) => v.components.find((r) => r.name === n);
    expect(row("wolfd/beta")).toMatchObject({ channel: "main", available: "0.2.0-main.7" });
    expect(row("wolfd/old")).toMatchObject({ channel: "stable", available: "0.1.9" });
  });

  it("normalises prefixes and a leading v, and keeps unknown as null", () => {
    expect(normalizeVersion("console/v0.2.0-main.4")).toBe("0.2.0-main.4");
    expect(normalizeVersion("v1.2.3")).toBe("1.2.3");
    expect(normalizeVersion(undefined)).toBeNull();
  });
});

describe("buildUpdatesView bundle machines", () => {
  const bundleManifest = { ...manifest, bundle: { version: "0.2.6594-main.1", url: "https://x", sha256: "a".repeat(64), publishedAt: "t" } };
  const view = (version: string, extra: object = {}, withBundle = true) =>
    buildUpdatesView({
      presence: {
        hub: { machine: "hub", entry: entry("hubd", "hub", { version: "0.2.0-main.7", channel: "main" }) },
        wolves: [],
        consoles: [],
        machines: [
          {
            id: "server-1",
            machine: "server-1",
            link: "online",
            at: 1,
            ageS: 1,
            versions: {},
            entries: [entry("workerd", "server-1", { version, channel: "main", ...(withBundle ? { components: { cli: "0.1.0" } } : {}), ...extra })],
          },
        ],
      } as unknown as PresenceResponse,
      manifests: { main: { manifest: bundleManifest } },
      commands: () => ["update.run"],
    }).components.find((r) => r.name === "workerd" && r.machine === "server-1");
  it("a bundle machine behind the bundle is available", () => {
    expect(view("0.2.6592-main.1")).toMatchObject({ current: "0.2.6592-main.1", available: "0.2.6594-main.1" });
  });
  it("a bundle machine on the bundle version has nothing available", () => {
    expect(view("0.2.6594-main.1")).toMatchObject({ available: null });
  });
  it("the machine's own newer updateState.latest is available", () => {
    const updateState = { target: "pack", state: "available", latest: "0.2.6600-main.1" };
    expect(view("0.2.6594-main.1", { updateState })).toMatchObject({ available: "0.2.6600-main.1" });
  });
  it("an old workerd keeps the component comparison", () => {
    expect(view("0.2.0-main.4", {}, false)).toMatchObject({ available: "0.2.0-main.7" });
  });
});

describe("buildUpdatesView worker machines", () => {
  it("shows no update for a part the bundle ships but a worker does not run", () => {
    const parts = { cli: "0.0.9", hubd: "0.1.0", console: "0.1.0" };
    const machine = (id: string) => ({
      id,
      machine: id,
      link: "online",
      at: 1,
      ageS: 1,
      versions: {},
      entries: [entry("workerd", id, { version: "0.2.0-main.7", channel: "main", components: parts })],
    });
    const v = buildUpdatesView({
      presence: {
        hub: { machine: "hub", entry: entry("hubd", "hub", { version: "0.2.0-main.7", channel: "main" }) },
        wolves: [],
        consoles: [],
        machines: [machine("hub-1"), machine("worker-1")],
      } as unknown as PresenceResponse,
      manifests: { main: { manifest } },
      commands: () => [],
      isHubHost: (id) => id === "hub-1",
    });
    const behind = v.components.filter((r) => r.available !== null).map((r) => [r.machine, r.name]);
    expect(behind).toEqual([
      ["hub-1", "cli"],
      ["hub-1", "hubd"],
      ["hub-1", "console"],
    ]);
    expect(v.components.filter((r) => r.machine === "worker-1").map((r) => r.name)).toEqual(["workerd"]);
  });
});
