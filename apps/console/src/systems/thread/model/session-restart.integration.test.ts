// wolfpack-test: no-cache
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createV1Client } from "@wolfpack/client";
import { restartRig, until, type RestartRig } from "../../../../../../packages/wolfd/dist/wolfd/testing/restart-rig.js";
import { createSdkThreadApi } from "../api";
import { acquireSession, type SessionLease } from "./session-registry";

let rig: RestartRig | undefined;
let lease: SessionLease | undefined;
afterEach(async () => {
  lease?.release();
  lease = undefined;
  await rig?.close();
  rig = undefined;
});

async function cutMidReply() {
  const r = (rig = await restartRig((call, restarted) => {
    if (!call.all.includes("tool_result")) return { tools: [{ tool: "bash", input: { command: "echo ran" } }], say: "FIRST" };
    return { hang: true, ...(restarted ? { say: "NEXT " } : {}) };
  }));
  const home = await r.home();
  await r.submit(home, "GO");
  await r.streamed(home, "partial");
  const api = createSdkThreadApi(
    createV1Client({ baseUrl: "http://wolf", fetch: (input, init) => fetch(String(input).replace("http://wolf", r.url()), init), streamRetryBaseMs: 50 }),
    { reopenDelayMs: 50 },
  );
  const open = () => (lease = acquireSession(api, home, 100)).session;
  const shown = () => JSON.stringify(lease!.session.getSnapshot().messages);
  const count = (text: string) => shown().split(text).length - 1;
  const afterRestart = async () => {
    await until("the new reply", () => count("NEXT"));
    assert.deepEqual({ asked: count('"GO"'), said: count("FIRST"), ran: count("echo ran"), cut: count("partial") }, { asked: 1, said: 1, ran: 1, cut: 0 });
  };
  const savedHalf = () => until("the thread read with the live text", () => lease!.session.getSnapshot().thread && count("FIRST") && count("partial"));
  return { r, open, count, savedHalf, afterRestart };
}

describe("the console's thread session across a wolfd restart (real process)", { timeout: 60_000 }, () => {
  it("shows the exchange once when the thread was opened during the reply", async () => {
    const t = await cutMidReply();
    t.open();
    await t.savedHalf();
    await t.r.restart("kill");
    await t.afterRestart();
  });

  it("shows the exchange once on a revisit that resumes the kept session", async () => {
    const t = await cutMidReply();
    t.open();
    await t.savedHalf();
    lease!.release();
    await t.r.restart("clean");
    t.open();
    await t.afterRestart();
  });
});
