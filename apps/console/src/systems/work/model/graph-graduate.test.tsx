/** The graph pane's Graduate (WK-16.5): when a node may graduate and why not, the guard's agreement with Work, and the button's states through the hook path. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { mountView, tick, unmountView } from "../../../testing/mount-view.tsx";
import { featureThreadRunning, graduateState } from "../../graph/model/graduate.ts";
import { graduateState as workGraduateState } from "./graduate.ts";
import { featureThreadRunning as workThreadRunning } from "./threads.ts";
import { GraduateButton } from "../../graph/views/graduate-button.tsx";
import { GraphPane } from "../../graph/views/graph-pane.tsx";

afterEach(unmountView);

describe("graduateState", () => {
  it("a feature is ready when it has tasks and all are complete; otherwise it says what is open", () => {
    const f = { kind: "feature", stage: "in_build" };
    assert.deepEqual(graduateState(f, [{ stage: "shipped" }, { stage: "shipped" }]), { show: true, ready: true, reason: "" });
    assert.equal(graduateState(f, [{ stage: "shipped" }, { stage: "in_build" }]).reason, "1 task open");
    assert.equal(graduateState(f, []).reason, "no tasks yet");
    assert.equal(graduateState({ kind: "feature", stage: "shipped" }, null).ready, true);
  });

  it("an initiative is ready only when its features are all graduated or archived, and shows no button when its children are unknown", () => {
    const i = { kind: "initiative", stage: "in_build" };
    assert.equal(
      graduateState(i, [
        { kind: "feature", stage: "shipped", graduated: true },
        { kind: "feature", stage: "shipped", archived: true },
      ]).ready,
      true,
    );
    assert.equal(
      graduateState(i, [
        { kind: "feature", stage: "shipped" },
        { kind: "feature", stage: "shipped", graduated: true },
      ]).reason,
      "1 feature not graduated",
    );
    assert.equal(graduateState(i, null).show, false);
    assert.equal(graduateState({ ...i, standing: true }, []).show, false);
  });

  it("a loose complete task shows Graduate; one inside a feature, or an archived item, shows nothing", () => {
    assert.equal(graduateState({ kind: "task", stage: "shipped" }, null, null).ready, true);
    assert.equal(graduateState({ kind: "task", stage: "shipped" }, null, { container: false }).show, false);
    assert.equal(graduateState({ kind: "feature", stage: "shipped", archived: true }, null).show, false);
  });
});

describe("graph copy of the Work guard", () => {
  it("gives the same answer as the Work rule for the same cases", () => {
    type Args = Parameters<typeof graduateState>;
    const cases: Args[] = [
      [{ kind: "feature", stage: "in_build" }, [{ stage: "shipped" }, { stage: "shipped" }], null],
      [{ kind: "feature", stage: "in_build" }, [{ stage: "shipped" }, { stage: "in_build" }], null],
      [{ kind: "feature", stage: "in_build" }, [], null],
      [{ kind: "feature", stage: "shipped" }, null, null],
      [{ kind: "feature", stage: "in_build" }, null, null],
      [{ kind: "initiative", stage: "in_build" }, [{ kind: "feature", stage: "shipped", graduated: true }], null],
      [{ kind: "initiative", stage: "in_build" }, [{ kind: "feature", stage: "shipped" }], null],
      [{ kind: "initiative", stage: "in_build" }, null, null],
      [{ kind: "initiative", stage: "in_build", standing: true }, [], null],
      [{ kind: "task", stage: "shipped" }, null, null],
      [{ kind: "task", stage: "shipped" }, null, { container: false }],
      [{ kind: "task", stage: "in_build" }, null, null],
      [{ kind: "feature", stage: "shipped", archived: true }, null, null],
    ];
    for (const [item, kids, parent] of cases)
      assert.deepEqual(graduateState(item, kids, parent), workGraduateState(item, kids as never, parent), JSON.stringify(cases.indexOf([item, kids, parent])));
    const f = { id: "t1", kind: "feature", boundWorkItem: "work-x-F", status: "busy" };
    const sets = [
      [f],
      [{ ...f, status: "idle" }],
      [
        { ...f, status: "idle" },
        { id: "c", parentThreadId: "t1", state: "running" },
      ],
      [{ ...f, closed: true }],
    ];
    for (const t of sets) for (const id of ["work-x-F", "work-x-OTHER"]) assert.equal(featureThreadRunning(t, id), workThreadRunning(t as never, id));
  });
});

describe("thread guard", () => {
  it("a feature is running while its open thread is busy or has a live child thread (WK-16.6), and not for a closed or idle one", () => {
    const f = { id: "t1", kind: "feature", boundWorkItem: "work-x-F", status: "busy" };
    assert.equal(featureThreadRunning([f], "work-x-F"), true);
    assert.equal(featureThreadRunning([{ ...f, status: "idle" }], "work-x-F"), false);
    assert.equal(
      featureThreadRunning(
        [
          { ...f, status: "idle" },
          { id: "c", parentThreadId: "t1", state: "running" },
        ],
        "work-x-F",
      ),
      true,
    );
    assert.equal(featureThreadRunning([{ ...f, closed: true }], "work-x-F"), false);
    assert.equal(featureThreadRunning([f], "work-x-OTHER"), false);
    const onTask = { ...f, boundItem: "work-x-Task" };
    assert.equal(featureThreadRunning([onTask], "work-x-F"), true);
  });
});

describe("graduate-button", () => {
  const mount = (threads: () => Promise<unknown>, calls: unknown[] = []) =>
    mountView(<GraduateButton id="work-x-F" />, {
      hash: "#/graph",
      api: {
        threads: { list: threads },
        work: {
          graduationStatus: async () => ({ state: "none" }),
          previewGraduation: async (a: unknown) => {
            calls.push(a);
            return {};
          },
        },
      },
    });
  const pill = (host: Element) => host.querySelector('[data-testid="pane-graduate"]') as HTMLButtonElement;

  it("starts the preview for the item when no thread runs", async () => {
    const calls: unknown[] = [];
    const m = await mount(async () => ({ items: [], next: null }), calls);
    assert.equal(pill(m.host).disabled, false);
    pill(m.host).click();
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(calls, [{ path: { id: "work-x-F" }, body: {} }]);
  });

  it("is disabled while a feature thread bound to the item is running", async () => {
    const m = await mount(async () => ({ items: [{ id: "t1", kind: "feature", boundWorkItem: "work-x-F", status: "busy" }], next: null }));
    assert.equal(pill(m.host).disabled, true);
  });

  it("says the thread check failed, and pressing it retries the list instead of graduating", async () => {
    const calls: unknown[] = [];
    let fail = true;
    const m = await mount(async () => {
      if (fail) throw new Error("down");
      return { items: [], next: null };
    }, calls);
    assert.equal(pill(m.host).disabled, false);
    assert.match(pill(m.host).getAttribute("aria-label") ?? "", /could not check running threads/i);
    assert.match(pill(m.host).getAttribute("title") ?? "", /could not check running threads/i);
    assert.match(pill(m.host).textContent ?? "", /Retry check/);
    fail = false;
    await act(async () => (pill(m.host).click(), await tick()));
    assert.deepEqual(calls, []);
    assert.equal(pill(m.host).getAttribute("aria-label"), null);
    await act(async () => (pill(m.host).click(), await tick()));
    assert.equal(calls.length, 1);
  });

  it("on a task in the graph pane does not wait for the thread list", async () => {
    const card = { id: "work:work-x-F", kind: "work", title: "T", parent: null, dependencies: [], counts: {} } as never;
    const nothing = () => {};
    const m = await mountView(<GraphPane card={card} onClose={nothing} onFocus={nothing} onSelectNode={nothing} onOpen={nothing} />, {
      hash: "#/graph",
      settle: false,
      api: {
        threads: { list: () => new Promise(() => {}) },
        work: {
          getRecord: async ({ path }: { path: { id: string } }) =>
            path.id === "work-x-F"
              ? { id: path.id, title: "T", kind: "task", stage: "shipped", partOf: "work-x-Inbox", plan: "", record: "", log: [] }
              : { id: path.id, title: "Inbox", kind: "initiative", stage: "plan", container: true, plan: "", record: "", log: [] },
          graduationStatus: async () => ({ state: "none" }),
        },
      },
    });
    await act(async () => tick(80, { settle: false }));
    assert.equal(pill(m.host).disabled, false);
  });
});
