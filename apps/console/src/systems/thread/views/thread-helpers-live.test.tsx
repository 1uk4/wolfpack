import { mountView, tick, unmountView } from "../../../testing/mount-view.tsx";
import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

const { ThreadPage } = await import("./index.ts");
const { createEventHub } = await import("../../../shared/events/hub.ts");
const { useSubagentChildren } = await import("../model/use-subagent-children.ts");

const ID = "howler/f1";
const closers: (() => void)[] = [];
afterEach(() => {
  unmountView();
  while (closers.length) closers.pop()!();
});

function pipe() {
  const queue: unknown[] = [];
  let wake = () => {};
  const push = (v: unknown) => (queue.push(v), wake());
  async function* read(signal?: AbortSignal) {
    signal?.addEventListener("abort", () => wake());
    while (!signal?.aborted) {
      if (queue.length === 0) await new Promise<void>((r) => (wake = r));
      while (queue.length) {
        const v = queue.shift();
        if (v instanceof Error) throw v;
        yield v;
      }
    }
  }
  return { push, read };
}

async function open() {
  let helpers: { id: string; title: string; state: string }[] = [];
  let held: Promise<void> | null = null;
  const read = async () => {
    const answer = helpers.map((h) => ({ ...h }));
    await held;
    return answer as never;
  };
  const events = pipe();
  const transcript = pipe();
  const hub = createEventHub({ open: (a) => events.read(a.signal), retryBaseMs: 5 });
  closers.push(() => hub.close());
  const api = {
    snapshotFirst: false,
    listThreads: async () => [],
    getThread: async () => ({ id: ID, wolf: "howler", kind: "feature", title: "t", busy: false, lastEventId: 0, messages: [], pendingCards: [] }),
    getThreadFocus: async () => ({ workspace: null, itemId: null }),
    watchThread: (_: string, o?: { signal?: AbortSignal; onState?: (s: "live") => void }) => (o?.onState?.("live"), transcript.read(o?.signal)),
    listChildren: read,
  };
  let shown = "";
  function Probe() {
    shown = useSubagentChildren(read, ID)
      .children.map((c) => `${c.title}:${c.state}`)
      .join(" ");
    return null;
  }
  await mountView(
    <>
      <ThreadPage api={api as never} id={ID} />
      <Probe />
    </>,
    { hash: "#/", api: {}, hub: hub as never },
  );
  const settle = () => act(() => tick(40));
  await settle();
  const at = "2027-01-01T00:00:00.000Z";
  const send = async (pushTo: ReturnType<typeof pipe>, ...frames: Record<string, unknown>[]) => {
    await act(async () => frames.forEach((f) => pushTo.push({ at, ...f })));
    await settle();
  };
  return {
    shown: () => shown,
    helpers: (state: string) => {
      helpers = [{ id: "c1", title: "scout", state }];
    },
    turnStarts: () => send(transcript, { type: "turn-start" }),
    turnEnds: () => send(transcript, { type: "turn-end", reason: "done" }),
    calls: (name: string, callId: string) =>
      send(transcript, { type: "tool-start", callId, name, args: {} }, { type: "tool-end", callId, result: "ok", isError: false }),
    hubSays: (type: string, data: Record<string, unknown>) => send(events, { type, data }),
    helperUpdated: (change: "spawned" | "finished") => send(events, { type: "thread.child-updated", data: { threadId: ID, childId: "c1", change } }),
    reconnect: async () => {
      await act(async () => events.push(new Error("connection lost")));
      await send(events, { type: "resync" });
    },
    hold: () => {
      let release = () => {};
      held = new Promise<void>((r) => (release = r));
      return async () => {
        held = null;
        await act(async () => release());
        await settle();
      };
    },
  };
}

describe("the helper list of an open thread page stays current", () => {
  it("shows a new helper when the parent's spawn call returns, with no helper event from the hub", async () => {
    const p = await open();
    await p.turnStarts();
    p.helpers("running");
    await p.calls("subagent", "call-1");
    assert.equal(p.shown(), "scout:running");
  });

  it("shows a settled helper running again when the parent's message call returns, with no helper event", async () => {
    const p = await open();
    p.helpers("done");
    await p.helperUpdated("finished");
    await p.turnStarts();
    p.helpers("running");
    await p.calls("subagent_message", "call-2");
    assert.equal(p.shown(), "scout:running");
  });

  for (const end of ["done", "failed"] as const) {
    it(`follows a helper that starts and ends ${end} after the parent's turn is over`, async () => {
      const p = await open();
      p.helpers("running");
      await p.helperUpdated("spawned");
      assert.equal(p.shown(), "scout:running");
      await p.turnStarts();
      await p.turnEnds();
      p.helpers(end);
      await p.helperUpdated("finished");
      assert.equal(p.shown(), `scout:${end}`);
    });
  }

  it("follows a state change of a live helper on the parent's thread.changed", async () => {
    const p = await open();
    p.helpers("queued");
    await p.helperUpdated("spawned");
    p.helpers("waiting");
    await p.hubSays("thread.changed", { wolf: "howler", threadId: ID, kind: "turn" });
    assert.equal(p.shown(), "scout:waiting");
  });

  it("shows what changed while the hub stream was down", async () => {
    const p = await open();
    p.helpers("done");
    await p.reconnect();
    assert.equal(p.shown(), "scout:done");
  });

  it("reads again at the end of a turn even when an older read is still on its way", async () => {
    const p = await open();
    await p.turnStarts();
    const release = p.hold();
    await p.helperUpdated("finished");
    p.helpers("done");
    await p.turnEnds();
    await release();
    assert.equal(p.shown(), "scout:done");
  });
});
