import { describe, expect, it } from "vitest";
import { mapAppEvent, stageLabel, failedLine, retryLabel, plainError, type UpdateState } from "./update-state.js";

const NOW = Date.parse("2026-11-09T12:00:00.000Z");
const app = { version: "0.2.0", channel: "stable" as const, now: NOW, host: "this Mac" };
const idle: UpdateState = {
  target: "app",
  host: "this Mac",
  state: "idle",
  current: "0.2.0",
  latest: null,
  progress: null,
  lastCheck: null,
  channel: "stable",
  auto: "on",
};

describe("mapAppEvent", () => {
  it("walks the updater events: checking, available, progress 0/50/100, ready, installing", () => {
    const checking = mapAppEvent(idle, { type: "checking" }, app);
    expect(checking).toEqual({ ...idle, state: "checking" });
    const available = mapAppEvent(checking, { type: "available", version: "0.2.1" }, app);
    expect(available).toMatchObject({ state: "available", current: "0.2.0", latest: "0.2.1", progress: null });
    expect(mapAppEvent(available, { type: "progress", percent: 0 }, app)).toMatchObject({ state: "downloading", progress: 0, latest: "0.2.1" });
    expect(mapAppEvent(available, { type: "progress", percent: 50.4 }, app)).toMatchObject({ state: "downloading", progress: 50 });
    expect(mapAppEvent(available, { type: "progress", percent: 100 }, app)).toMatchObject({ state: "downloading", progress: 100 });
    const ready = mapAppEvent(available, { type: "downloaded", version: "0.2.1" }, app);
    expect(ready).toMatchObject({ state: "ready", latest: "0.2.1", progress: 100 });
    expect(mapAppEvent(ready, { type: "installing" }, app)).toMatchObject({ state: "installing", latest: "0.2.1" });
  });

  it("not-available is idle with the check time recorded", () => {
    expect(mapAppEvent({ ...idle, state: "checking" }, { type: "not-available" }, app)).toEqual({
      ...idle,
      state: "idle",
      latest: "0.2.0",
      lastCheck: "2026-11-09T12:00:00.000Z",
    });
  });

  it("an error becomes failed with a plain message and keeps the versions", () => {
    const s = mapAppEvent(
      { ...idle, state: "checking" },
      { type: "error", message: "net::ERR_INTERNET_DISCONNECTED at https://github.com/x/latest-mac.yml" },
      app,
    );
    expect(s).toMatchObject({
      state: "failed",
      current: "0.2.0",
      error: { code: "offline", message: "Couldn't reach the update server. Check your internet connection and try again.", retryable: true },
    });
  });
});

describe("review fixes", () => {
  it("an installing step older than 5 minutes is idle, a fresh one installing", () => {
    expect(mapAppEvent(undefined, { type: "installing", at: NOW - 6 * 60_000 }, app).state).toBe("idle");
    expect(mapAppEvent(undefined, { type: "installing", at: NOW - 60_000 }, app).state).toBe("installing");
  });

  it("a background error is failed and quiet; a user error is not quiet", () => {
    const raw = { type: "error" as const, message: "ERR_INTERNET_DISCONNECTED" };
    expect(mapAppEvent(undefined, { ...raw, background: true }, app).error?.quiet).toBe(true);
    expect(mapAppEvent(undefined, raw, app).error?.quiet).toBeUndefined();
  });

  it("only a real 404 status is a missing feed, not a port or id containing 404", () => {
    expect(plainError("app", { message: "404 Not Found" }).code).toBe("feed-missing");
    expect(plainError("app", { message: "status 404" }).code).toBe("feed-missing");
    expect(plainError("app", { message: "connect failed localhost:4040" }).code).toBe("unknown");
    expect(plainError("app", { message: "bad id a404b" }).code).toBe("unknown");
    expect(plainError("app", { message: "port 404 refused" }).code).toBe("unknown");
  });
});

describe("plainError", () => {
  const c = { version: "0.2.0" };
  it("offline, missing feed, checksum, rolled back and unknown each get one plain sentence", () => {
    expect(plainError("app", { message: "getaddrinfo ENOTFOUND github.com" }, c)).toEqual({
      code: "offline",
      message: "Couldn't reach the update server. Check your internet connection and try again.",
      retryable: true,
    });
    expect(plainError("app", { message: 'HttpError: 404 "method: GET url: https://x" Headers: {...}' }, c)).toEqual({
      code: "feed-missing",
      message: "No update is published yet. Wolfpack 0.2.0 is the newest version.",
      retryable: false,
    });
    expect(plainError("pack", { code: "checksum" }, c)).toEqual({
      code: "checksum",
      message: "The downloaded update did not match its checksum, so it was not installed. Try again later.",
      retryable: true,
    });
    expect(plainError("pack", { code: "rolled-back" }, c)).toEqual({
      code: "rolled-back",
      message: "The update did not start cleanly, so the previous version was put back.",
      retryable: false,
    });
    expect(plainError("app", { message: "boom at /home/dev/x.js --flag" }, c)).toEqual({
      code: "unknown",
      message: "The update failed. Try again later, and if it keeps failing check the logs.",
      retryable: true,
    });
  });
});

describe("update vocabulary (work-wolfpack-s0Tnbth)", () => {
  it("words a failure as 'Update failed: <plain reason>' with a Retry button", () => {
    const failed: UpdateState = {
      ...idle,
      state: "failed",
      error: { code: "offline", message: "Couldn't reach the update server. Check your internet connection and try again.", retryable: true },
    };
    expect(failedLine(failed)).toBe("Update failed: Couldn't reach the update server. Check your internet connection and try again.");
    expect(failedLine({ ...idle, state: "failed" })).toBe("Update failed");
    expect(retryLabel).toBe("Retry");
  });
});

describe("stageLabel", () => {
  it("gives the five owner-approved labels and nothing for the quiet stages", () => {
    const at = (state: UpdateState["state"], progress: number | null = null): UpdateState => ({ ...idle, state, progress });
    expect(stageLabel(at("checking"))).toBe("Checking for updates…");
    expect(stageLabel(at("downloading", 42))).toBe("Downloading 42%");
    expect(stageLabel(at("downloading"))).toBe("Downloading 0%");
    expect(stageLabel(at("ready", 100))).toBe("Ready, restart to update");
    expect(stageLabel(at("installing"))).toBe("Installing…");
    expect(stageLabel(at("failed"))).toBe("Update failed");
    for (const s of ["idle", "available", "updated", "manual", "paused", "stale"] as const) expect(stageLabel(at(s))).toBeNull();
  });
});
