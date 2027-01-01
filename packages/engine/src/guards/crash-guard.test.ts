import { describe, it, expect, vi, beforeEach } from "vitest";
import { EventEmitter } from "node:events";
import { inspect } from "node:util";
import { installCrashGuard, postStartRejectionCount, resetPostStartRejectionCount } from "./crash-guard.js";

const setup = () => {
  const proc = new EventEmitter();
  const exit = vi.fn();
  const log = vi.fn();
  const guard = installCrashGuard(proc as never, "workerd", { exit, log });
  return { proc, exit, log, guard };
};

describe("installCrashGuard", () => {
  beforeEach(() => resetPostStartRejectionCount());
  it("exits 1 on an unhandled rejection before startup completes", () => {
    const { proc, exit } = setup();
    proc.emit("unhandledRejection", new Error("early"));
    expect(exit).toHaveBeenCalledWith(1);
  });
  it("after startup, logs the rejection with its stack and stays alive", () => {
    const { proc, exit, log, guard } = setup();
    guard.markStarted();
    const err = new Error("late");
    proc.emit("unhandledRejection", err);
    expect(exit).not.toHaveBeenCalled();
    expect(String(log.mock.calls[0]![1])).toContain(err.stack!.split("\n")[1]!.trim());
  });
  it("counts post-start rejections and numbers them in the log line; startup rejections are not counted", () => {
    const { proc, log, guard } = setup();
    proc.emit("unhandledRejection", new Error("early"));
    expect(postStartRejectionCount()).toBe(0);
    guard.markStarted();
    proc.emit("unhandledRejection", new Error("a"));
    proc.emit("unhandledRejection", new Error("b"));
    expect(postStartRejectionCount()).toBe(2);
    expect(String(log.mock.calls[2]![0])).toContain("[workerd] Unhandled rejection #2");
  });
  const failedFetch = () => new TypeError("fetch failed", { cause: Object.assign(new Error("connect"), { code: "ECONNREFUSED", config: "hidden-value" }) });
  it.each([
    ["the type and field names of an object", { message: "hidden-value", headers: { authorization: "hidden-value" } }, "Object with fields: message, headers"],
    ["an error's stack", Object.assign(new Error("boom"), { config: "hidden-value" }), "Error: boom"],
    ["why a request failed", failedFetch(), "[ECONNREFUSED]"],
    ["each failure in a group", new AggregateError([failedFetch()], "all failed"), "[ECONNREFUSED]"],
    ["no code that isn't a system code", Object.assign(new Error("boom"), { code: "hidden-value" }), "Error: boom"],
    ["the message when the stack isn't text", Object.assign(new Error("boom"), { stack: { config: "hidden-value" } }), "boom"],
  ])("logs %s and no field values, for a rejection and an exception", (_name, thrown, expected) => {
    for (const event of ["unhandledRejection", "uncaughtException"]) {
      const { proc, log, guard } = setup();
      guard.markStarted();
      proc.emit(event, thrown);
      const line = inspect(log.mock.calls, { depth: null });
      expect(line).toContain(expected);
      expect(line).not.toContain("hidden-value");
    }
  });
  it("stays up after startup when the rejected value can't be read", () => {
    const { proc, exit, log, guard } = setup();
    guard.markStarted();
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    proc.emit("unhandledRejection", proxy);
    expect(exit).not.toHaveBeenCalled();
    expect(log.mock.calls[0]![1]).toBe("a value that can't be read");
  });
  it("ends when errors name each other as the cause", () => {
    const { proc, log, guard } = setup();
    guard.markStarted();
    const err = new Error("loop");
    err.cause = err;
    proc.emit("unhandledRejection", err);
    expect(String(log.mock.calls[0]![1]).match(/caused by/g)).toHaveLength(3);
  });
  it("an uncaught exception always exits, started or not", () => {
    const { proc, exit, guard } = setup();
    guard.markStarted();
    proc.emit("uncaughtException", new Error("x"));
    expect(exit).toHaveBeenCalledWith(1);
  });
});
