/** Seam: src/shared/chat-bar/chat-bar-io (onOwnThreadPage, swapTarget, paneShowing, threadPaneRoute) against layouts. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Layout } from "./layout.ts";
import { onOwnThreadPage, paneShowing, swapTarget, threadPaneRoute } from "../chat-bar/chat-bar-io.ts";

const View = () => null;
const systems = [
  { id: "thread", nav: [], routes: [{ id: "threads", path: "/threads", title: "Threads", view: View }] },
  { id: "work", nav: [], routes: [{ id: "work", path: "/work", title: "Work", view: View }] },
] as unknown as Parameters<typeof swapTarget>[1];

const layout = (routes: string[], focus = 0): Layout => ({
  v: 1,
  panes: routes.map((route, i) => ({ id: `p${i}`, route, history: [] })),
  ratio: 0.5,
  full: null,
  focus,
});
const A = threadPaneRoute("howler/a");
const B = threadPaneRoute("howler/b");

describe("chat-bar-io", () => {
  it("builds the pane route a thread opens at", () => {
    assert.equal(threadPaneRoute("howler/a"), "/threads?id=howler%2Fa");
  });

  it("is on its own thread page only when the focused pane shows the attached thread", () => {
    const ref = { threadId: "howler/a" };
    assert.equal(onOwnThreadPage(layout([A, "/work"], 0), systems, ref), true);
    assert.equal(onOwnThreadPage(layout([A, "/work"], 1), systems, ref), false);
    assert.equal(onOwnThreadPage(layout([B]), systems, ref), false);
    assert.equal(onOwnThreadPage(layout([A]), systems, null), false);
  });

  it("offers a swap only when the focused pane shows a thread other than the attached one", () => {
    assert.deepEqual(swapTarget(layout([B, A], 0), systems, { threadId: "howler/a" }), { wolf: "howler", slug: "b", threadId: "howler/b" });
    assert.equal(swapTarget(layout([A], 0), systems, { threadId: "howler/a" }), null);
    assert.equal(swapTarget(layout(["/work"], 0), systems, { threadId: "howler/a" }), null);
    assert.equal(swapTarget(layout([B], 0), systems, null), null);
  });

  it("finds the pane showing a thread, the focused one first", () => {
    assert.equal(paneShowing(layout([A, B], 1), systems, "howler/a"), 0);
    assert.equal(paneShowing(layout([A, A], 1), systems, "howler/a"), 1);
    assert.equal(paneShowing(layout([A, "/work"]), systems, "howler/b"), -1);
  });
});
