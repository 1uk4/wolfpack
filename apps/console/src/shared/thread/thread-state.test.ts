import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { durationText, threadLine, wolfLink } from "./thread-state.ts";

const T = "2027-01-01T10:00:00Z";
const now = Date.parse("2027-01-01T10:12:30Z");

describe("threadLine", () => {
  it("puts needs you first, then failed, compacting, working and errored", () => {
    const busy = { status: "busy", turnStartedAt: T, compactingSince: T, erroredAt: T };
    assert.deepEqual(threadLine(busy, { needsSince: "2027-01-01T10:08:00Z" }), { kind: "needs-you", since: "2027-01-01T10:08:00Z" });
    assert.deepEqual(threadLine({ ...busy, state: "failed" }), { kind: "failed" });
    assert.deepEqual(threadLine(busy), { kind: "compacting", since: T });
    assert.deepEqual(threadLine({ status: "busy", turnStartedAt: T }), { kind: "working", since: T });
    assert.deepEqual(threadLine({ status: "idle", erroredAt: T }), { kind: "errored" });
    assert.equal(threadLine({ status: "idle" }), null);
  });
  it("adds how long a working turn has had no output, only while it works", () => {
    const busy = { status: "busy", turnStartedAt: T, quietSince: "2027-01-01T10:02:00Z" };
    assert.deepEqual(threadLine(busy), { kind: "working", since: T, quietSince: "2027-01-01T10:02:00Z" });
    assert.deepEqual(threadLine({ status: "idle", quietSince: T }), null);
  });
  it("gives no time that was not recorded", () => {
    assert.deepEqual(threadLine({ status: "busy" }), { kind: "working" });
    assert.deepEqual(threadLine({ status: "needs-you" }), { kind: "needs-you" });
    assert.equal(durationText(undefined, now), "");
    assert.equal(durationText(T, now), "12 min");
    assert.equal(durationText(T, Date.parse(T) + 59_000), "");
    assert.equal(durationText(T, Date.parse(T) + 60_000), "1 min");
  });
  it("says nothing about the turn of a wolf that is out of reach, but keeps needs you", () => {
    assert.equal(threadLine({ status: "busy", turnStartedAt: T, erroredAt: T }, { away: true }), null);
    assert.equal(threadLine({ status: "needs-you" }, { away: true })?.kind, "needs-you");
  });
});

describe("wolfLink", () => {
  it("reads updating only from a recent updater report, else offline", () => {
    const at = (state: string, lastCheck: string) => wolfLink({ online: false, update: { state, lastCheck } }, now);
    assert.equal(at("installing", "2027-01-01T10:05:00Z"), "updating");
    assert.equal(at("installing", "2027-01-01T10:00:00Z"), "offline");
    assert.equal(at("updated", "2027-01-01T10:11:00Z"), "updating");
    assert.equal(at("updated", "2027-01-01T10:10:00Z"), "offline");
    assert.equal(at("idle", "2027-01-01T10:12:00Z"), "offline");
    assert.equal(wolfLink({ online: true, update: { state: "installing", lastCheck: "2027-01-01T10:12:00Z" } }, now), "online");
  });
});
