/** Seam: ThreadStatus, the pane header's status slot: the git row and the cost come from GET /v1/threads/:id/git and /cost (F17f A3b, work-wolfpack-nN6Dwwj), fresh on thread events and at turn end. Fake SDK, real data layer, in a DOM. */
import { act, useState } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { V1ClientError } from "@wolfpack/client/browser";
import { mountView, fakeHub, tick, text, unmountView } from "../../../testing/mount-view.tsx";

const { ThreadStatus } = await import("./thread-status.tsx");

afterEach(() => {
  mock.timers.reset();
  unmountView();
});

const GIT = { branch: "feat/alpha-lamp", base: "wolf/wolf2", ahead: 2, behind: 1, dirty: true, changed: 3, head: { sha: "abc1234", subject: "Fix the lamp" } };
const COST = { input: 1200, output: 340, cacheRead: 9000, cacheWrite: 50, calls: 7, usd: 0.4321, partial: false };

function fakeApi(o: { git?: unknown; cost?: unknown } = {}) {
  const calls = { git: 0, cost: 0 };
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

describe("ThreadStatus turn timer", () => {
  it("puts the turn timer right after the Working text, before the cost and the badge", async () => {
    const { api } = fakeApi();
    const m = await mountView(
      <ThreadStatus threadId="alpha/t1" working={true} state={"live" as never} timer={<span data-testid="turn-timer">1m 00s</span>} />,
      { hash: "#/", api },
    );
    const w = m.host.querySelector("[data-testid=thread-working]");
    assert.equal(w?.nextElementSibling?.getAttribute("data-testid"), "turn-timer");
  });
});

describe("ThreadStatus cost", () => {
  it("shows the cost in dollars with counts, and no git row", async () => {
    const { api } = fakeApi();
    const m = await mountView(status(), { hash: "#/", api });
    assert.ok(m.host.querySelector("[data-testid=thread-git]") === null);
    assert.match(text(m.host), /\$0\.43/);
    assert.match(text(m.host), /7 calls/);
  });

  it("says no cost data when usd is null, and marks a partial total with its since date", async () => {
    const { api } = fakeApi({ cost: { ...COST, usd: null, partial: true, since: "2026-11-20T08:00:00.000Z" } });
    const m = await mountView(status(), { hash: "#/", api });
    assert.match(text(m.host), /no cost data/);
    assert.match(text(m.host), /since 2026-11-20/);
  });

  it("draws no cost when the server does not know it", async () => {
    const { api } = fakeApi({ cost: notFound() });
    const m = await mountView(status(), { hash: "#/", api });
    assert.ok(m.host.querySelector("[data-testid=thread-cost]") === null);
  });

  it("reads the cost when the turn ends, and the cost once more 6 s later", async () => {
    const { api, calls } = fakeApi();
    await mountView(<Harness start />, { hash: "#/", api });
    assert.equal(calls.cost, 1);
    mock.timers.enable({ apis: ["setTimeout"] });
    await act(async () => {
      setWorking(false);
    });
    mock.timers.tick(6000);
    mock.timers.reset();
    await act(async () => {
      await tick();
    });
    assert.equal(calls.cost, 3);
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
