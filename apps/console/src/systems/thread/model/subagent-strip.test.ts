/** Seam: systems/thread/model/strip-rows: the subagent modal's steer/resume hint and send retry. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { messageHint, sendMessage } = await import("./strip-rows.ts");

describe("sending a message", () => {
  const conflict = Object.assign(new Error("busy"), { status: 409 });
  it("retries once the other way on a real 409", async () => {
    const modes: string[] = [];
    await sendMessage(async (m: string) => {
      modes.push(m);
      if (modes.length === 1) throw conflict;
    }, "steer");
    assert.deepEqual(modes, ["steer", "reject"]);
  });
  it("does not resend on an error that is not a 409, even if its text says busy or running", async () => {
    const modes: string[] = [];
    await assert.rejects(
      sendMessage(async (m: string) => {
        modes.push(m);
        throw new Error("the agent is busy running");
      }, "steer"),
      { message: "the agent is busy running" },
    );
    assert.deepEqual(modes, ["steer"]);
  });
});

describe("message hint", () => {
  it("steers a running or queued child and resumes any other", () => {
    assert.deepEqual(messageHint("running"), { mode: "steer", text: "The subagent is running: your message steers it." });
    assert.equal(messageHint("queued").mode, "steer");
    assert.deepEqual(messageHint("done"), { mode: "resume", text: "The subagent is not running: your message resumes it." });
    assert.equal(messageHint(undefined).mode, "resume");
  });
});
