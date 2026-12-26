// wolfpack-test: no-cache
import { describe, expect, it } from "vitest";
import { startChannelCheck, checkedUpdateState } from "./channel-check.js";
import { idleStatus, type UpdateStatus } from "./status.js";

const ctx = { host: "server-1", current: "1.0.0", channel: "stable" as const, previous: "0.9.0", auto: false };
const st = (p: Partial<UpdateStatus>): UpdateStatus => ({ ...idleStatus(0), ...p });
const check = (latest: string | null) => ({ latest, channel: "stable" as const, at: "2026-01-01T00:00:00.000Z" });

describe("checkedUpdateState", () => {
  it("lets a run in flight win", () => {
    expect(checkedUpdateState(st({ state: "downloading", to: "1.1.0" }), check("1.1.0"), ctx)).toMatchObject({ state: "downloading" });
    expect(checkedUpdateState(st({ state: "waiting-idle", pendingIdle: true }), check("1.1.0"), ctx)).toMatchObject({
      state: "installing",
      phase: "waiting-idle",
    });
  });
  it("keeps failed and rolled-back visible", () => {
    expect(checkedUpdateState(st({ state: "failed", error: "x" }), check("1.1.0"), ctx)).toMatchObject({ state: "failed" });
    expect(checkedUpdateState(st({ state: "rolled-back", rolledBack: true }), check("1.1.0"), ctx)).toMatchObject({ state: "failed" });
  });
  it("reports available when healthy and the channel is newer", () => {
    expect(checkedUpdateState(st({ state: "healthy", to: "1.0.0" }), check("1.1.0"), ctx)).toMatchObject({
      state: "available",
      current: "1.0.0",
      latest: "1.1.0",
      auto: "off",
      previous: "0.9.0",
    });
  });
  it("reports idle when healthy on the same or a newer version", () => {
    expect(checkedUpdateState(st({ state: "healthy" }), check("1.0.0"), ctx)).toMatchObject({ state: "idle" });
    expect(checkedUpdateState(st({ state: "healthy" }), check("0.8.0"), ctx)).toMatchObject({ state: "idle" });
  });
  it("uses the check alone when there is no status file", () => {
    expect(checkedUpdateState(undefined, check("1.2.0"), ctx)).toMatchObject({ state: "available", latest: "1.2.0" });
    expect(checkedUpdateState(undefined, undefined, ctx)).toMatchObject({ state: "idle" });
  });
  it("keeps the machine's auto setting", () => {
    expect(checkedUpdateState(undefined, check("1.2.0"), { ...ctx, auto: true })).toMatchObject({ state: "available", auto: "on" });
  });
});

const manifest = (version: string) => new Response(JSON.stringify({ bundle: { version, url: "https://github.com/x", sha256: "a".repeat(64) } }));
const byUrl = (async (u: string) => manifest(u.endsWith("main.json") ? "3.0.0-main.1" : "2.0.0")) as unknown as typeof fetch;
const manifestUrl = (c: string) => `https://github.com/${c}.json`;

describe("startChannelCheck", () => {
  it("keeps the channel's bundle version from the first check in memory", async () => {
    const f = (async () =>
      new Response(JSON.stringify({ bundle: { version: "2.0.0", url: "https://github.com/x", sha256: "a".repeat(64) } }))) as unknown as typeof fetch;
    const c = startChannelCheck({ channel: () => "stable", manifestUrl: () => "https://github.com/m.json", fetch: f });
    await c.first;
    c.stop();
    expect(c.result()?.latest).toBe("2.0.0");
  });

  it("offers nothing, without failing, when the manifest has no bundle", async () => {
    const f = (async () => new Response(JSON.stringify({ schema: 1, components: { cli: {} } }))) as unknown as typeof fetch;
    const c = startChannelCheck({ channel: () => "stable", manifestUrl, fetch: f });
    await c.first;
    c.stop();
    expect(c.result()).toMatchObject({ channel: "stable", latest: null });
  });

  it("never offers the old channel's version after a switch, and re-checks at once", async () => {
    let channel: "stable" | "main" = "main";
    const c = startChannelCheck({ channel: () => channel, manifestUrl, fetch: byUrl });
    await c.first;
    channel = "stable";
    expect(c.result()).toBeUndefined();
    await expect.poll(() => c.result()?.latest).toBe("2.0.0");
    c.stop();
  });
  it("fetches nothing while disabled, then checks once enabled", async () => {
    let enabled = false;
    const urls: string[] = [];
    const f = (async (u: string) => (urls.push(u), manifest("2.0.0"))) as unknown as typeof fetch;
    const c = startChannelCheck({ channel: () => "stable", manifestUrl, fetch: f, enabled: () => enabled });
    await c.first;
    expect(c.result()).toBeUndefined();
    expect(urls).toEqual([]);
    enabled = true;
    await expect.poll(() => c.result()?.latest).toBe("2.0.0");
    c.stop();
  });
});
