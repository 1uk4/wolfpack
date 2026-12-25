// wolfpack-test: no-cache
import { describe, expect, it } from "vitest";
import { startRootCheck, rootUpdateState } from "./root-check.js";
import { idleStatus, type UpdateStatus } from "./status.js";

const ctx = { host: "server-1", current: "1.0.0", channel: "stable" as const, previous: "0.9.0" };
const st = (p: Partial<UpdateStatus>): UpdateStatus => ({ ...idleStatus(0), ...p });
const check = (latest: string | null) => ({ latest, at: "2026-01-01T00:00:00.000Z" });

describe("rootUpdateState", () => {
  it("lets a run in flight win", () => {
    expect(rootUpdateState(st({ state: "downloading", to: "1.1.0" }), check("1.1.0"), ctx)).toMatchObject({ state: "downloading" });
    expect(rootUpdateState(st({ state: "waiting-idle", pendingIdle: true }), check("1.1.0"), ctx)).toMatchObject({
      state: "installing",
      phase: "waiting-idle",
    });
  });
  it("keeps failed and rolled-back visible", () => {
    expect(rootUpdateState(st({ state: "failed", error: "x" }), check("1.1.0"), ctx)).toMatchObject({ state: "failed" });
    expect(rootUpdateState(st({ state: "rolled-back", rolledBack: true }), check("1.1.0"), ctx)).toMatchObject({ state: "failed" });
  });
  it("reports available when healthy and the channel is newer", () => {
    expect(rootUpdateState(st({ state: "healthy", to: "1.0.0" }), check("1.1.0"), ctx)).toMatchObject({
      state: "available",
      current: "1.0.0",
      latest: "1.1.0",
      auto: "off",
      previous: "0.9.0",
    });
  });
  it("reports idle when healthy on the same or a newer version", () => {
    expect(rootUpdateState(st({ state: "healthy" }), check("1.0.0"), ctx)).toMatchObject({ state: "idle" });
    expect(rootUpdateState(st({ state: "healthy" }), check("0.8.0"), ctx)).toMatchObject({ state: "idle" });
  });
  it("uses the check alone when there is no status file", () => {
    expect(rootUpdateState(undefined, check("1.2.0"), ctx)).toMatchObject({ state: "available", latest: "1.2.0" });
    expect(rootUpdateState(undefined, undefined, ctx)).toMatchObject({ state: "idle" });
  });
});

describe("startRootCheck", () => {
  it("keeps the channel's bundle version from the first check in memory", async () => {
    const f = (async () =>
      new Response(JSON.stringify({ bundle: { version: "2.0.0", url: "https://github.com/x", sha256: "a".repeat(64) } }))) as unknown as typeof fetch;
    const c = startRootCheck({ channel: () => "stable", manifestUrl: () => "https://github.com/m.json", fetch: f });
    await c.first;
    c.stop();
    expect(c.result()?.latest).toBe("2.0.0");
  });
});
