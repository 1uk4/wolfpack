/** Seam: ThreadStatus, the pane header's status slot: the thread's state, and the cost read again at turn end. Fake SDK, real data layer, in a DOM. */
import { act, useState } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { V1ClientError } from "@wolfpack/client/browser";
import { mountView, fakeHub, tick, text, unmountView } from "../../../testing/mount-view.tsx";

const { ThreadStatus } = await import("./thread-status.tsx");
const { ThreadStats } = await import("./header/thread-stats.tsx");

afterEach(() => {
  mock.timers.reset();
  unmountView();
});

const GIT = { branch: "feat/alpha-lamp", base: "wolf/wolf2", ahead: 2, behind: 1, dirty: true, changed: 3, head: { sha: "abc1234", subject: "Fix the lamp" } };
const COST = { input: 1200, output: 340, cacheRead: 9000, cacheWrite: 50, calls: 7, usd: 0.4321, partial: false };

function fakeApi(o: { git?: unknown; cost?: unknown } = {}) {
  const calls = { git: 0, cost: 0, split: 0 };
  const answer = async (v: unknown) => {
    if (v instanceof Error) throw v;
    return v;
  };
  const api = {
    threads: {
      git: async () => {
        calls.git++;
        return answer("git" in o ? o.git : GIT);
      },
      costSplit: async () => {
        calls.split++;
        throw notFound();
      },
      cost: async () => {
        calls.cost++;
        return answer("cost" in o ? o.cost : COST);
      },
    },
  };
  return { api, calls };
}
const notFound = () => new V1ClientError("not_found", "no such thread");
const status = (working = false) => <ThreadStatus threadId="alpha/t1" working={working} state={"live" as never} />;

let setWorking: (w: boolean) => void = () => {};
function Harness({ start }: { start: boolean }) {
  const [w, set] = useState(start);
  setWorking = set;
  return status(w);
}

describe("ThreadStatus away", () => {
  it("holds the status text still while the window is not in use", async () => {
    const doc = document as unknown as { hasFocus?: () => boolean };
    const { api } = fakeApi();
    const m = await mountView(status(true), { hash: "#/", api });
    const style = () => m.host.querySelector("[data-testid=thread-working]")!.getAttribute("style") ?? "";
    try {
      await act(async () => {
        doc.hasFocus = () => false;
        window.dispatchEvent(new window.Event("blur"));
      });
      assert.match(style(), /animation-play-state:\s*paused/);
    } finally {
      delete doc.hasFocus;
    }
  });
});

describe("ThreadStatus state", () => {
  it("says how long the turn has run, how many questions wait, or that it compacts", async () => {
    const started = new Date(Date.now() - 12 * 60_000 - 5000).toISOString();
    const say = async (working: boolean, facts: Record<string, unknown>) => {
      const { api } = fakeApi();
      const m = await mountView(<ThreadStatus threadId="alpha/t1" working={working} state={"live" as never} facts={facts} />, { hash: "#/", api });
      const out = text(m.host.querySelector("[data-testid=thread-status]")!);
      unmountView();
      return out;
    };
    assert.match(await say(true, { turnStartedAt: started }), /Working…\s*12 min/);
    assert.match(await say(false, { questions: 2 }), /Needs you · 2 questions/);
    assert.match(await say(true, { compacting: true }), /Compacting…/);
  });
});

describe("ThreadStatus needs you", () => {
  it("shows Needs you over a running turn, also before any card is loaded", async () => {
    const { api } = fakeApi();
    const m = await mountView(<ThreadStatus threadId="alpha/t1" working state={"live" as never} facts={{ needsYou: true }} />, { hash: "#/", api });
    assert.equal(text(m.host.querySelector("[data-testid=thread-working]")!), "Needs you");
  });
});

describe("ThreadStatus cost", () => {
  it("reads the cost and its split when the turn ends, and once more 6 s later", async () => {
    const { api, calls } = fakeApi();
    await mountView(
      <>
        <Harness start />
        <ThreadStats threadId="alpha/t1" kind="home" context={null} tasks={null} wolf="alpha" helpers={[]} />
      </>,
      { hash: "#/", api },
    );
    assert.deepEqual(calls, { git: 0, cost: 1, split: 1 });
    mock.timers.enable({ apis: ["setTimeout"] });
    await act(async () => {
      setWorking(false);
    });
    mock.timers.tick(6000);
    mock.timers.reset();
    await act(async () => {
      await tick();
    });
    assert.deepEqual(calls, { git: 0, cost: 3, split: 3 });
  });
});

describe("ThreadStatus working cue", () => {
  it("says Working… while working and Idle when idle, with no mark of its own", async () => {
    const { api } = fakeApi();
    const busy = await mountView(status(true), { hash: "#/", api });
    assert.match(text(busy.host), /Working/);
    assert.ok(busy.host.querySelector("svg[viewBox='0 0 64 64']") === null);
    unmountView();
    const idle = await mountView(status(false), { hash: "#/", api });
    assert.match(text(idle.host), /Idle/);
  });
});
