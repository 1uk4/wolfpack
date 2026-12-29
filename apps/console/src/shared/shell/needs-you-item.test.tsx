import { button, mountView, tick, unmountView } from "../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";
import type { NeedsYouItem } from "@wolfpack/protocol";

const { Item } = await import("./needs-you-item.tsx");
const { onRunOpen } = await import("../chat-bar/run/run-open.ts");

afterEach(unmountView);

const loop: NeedsYouItem = {
  key: "loop:work-alpha-L0000001",
  kind: "loop",
  raisedAt: "2026-12-01T09:00:00Z",
  headline: "Digest: review PR",
  workId: "work-alpha-L0000001",
};
const withThread: NeedsYouItem = { ...loop, wolf: "wolf-a", threadId: "t9" };
const mount = (item: NeedsYouItem, get: () => Promise<unknown>) =>
  mountView(<Item item={item} href={null} canAct now={Date.parse("2026-12-01T10:00:00Z")} />, { hash: "#/work", api: { threads: { get } } });
const openThread = async (host: Element) => {
  await act(async () => {
    button(host, /Open thread/)!.click();
    await tick();
  });
};

describe("Needs you loop entry", () => {
  it("links the headline to the run's thread", async () => {
    const m = await mount(withThread, async () => ({}));
    assert.equal(m.host.querySelector("a")!.getAttribute("href"), "#/threads?id=t9");
  });

  it("Open thread goes to the run's thread while it exists", async () => {
    const m = await mount(withThread, async () => ({}));
    await openThread(m.host);
    assert.equal(window.location.hash, "#/threads?id=t9");
  });

  it("Open thread falls back to the Loops page when the thread is gone (404)", async () => {
    const m = await mount(withThread, () => Promise.reject({ status: 404 }));
    await openThread(m.host);
    assert.equal(window.location.hash, "#/loops");
  });

  it("Open thread stays put and says so when the check fails on the network", async () => {
    const m = await mount(withThread, () => Promise.reject({ status: 503 }));
    await openThread(m.host);
    assert.equal(window.location.hash, "#/work");
    assert.match(m.host.querySelector("[role=alert]")!.textContent ?? "", /Couldn't check the thread/);
  });

  it("links to the Loops page when the run has no thread", async () => {
    const m = await mount(loop, async () => ({}));
    assert.equal(m.host.querySelector("a")!.getAttribute("href"), "#/loops");
    await openThread(m.host);
    assert.equal(window.location.hash, "#/loops");
  });

  it("disables Open thread while the check runs", async () => {
    let release: (v: unknown) => void = () => undefined;
    const m = await mount(withThread, () => new Promise((r) => (release = r)));
    await act(async () => {
      button(m.host, /Open thread/)!.click();
      await tick();
    });
    assert.equal(button(m.host, /Open thread/)!.disabled, true);
    await act(async () => {
      release({});
      await tick();
    });
  });

  it("moves the chat to the run only when its thread opens", async () => {
    const moved: string[] = [];
    const off = onRunOpen((id) => moved.push(id));
    const failed = await mount(withThread, () => Promise.reject({ status: 503 }));
    await openThread(failed.host);
    const gone = await mount(withThread, () => Promise.reject({ status: 404 }));
    await openThread(gone.host);
    assert.deepEqual(moved, []);
    const m = await mount(withThread, async () => ({}));
    await act(async () => {
      m.host.querySelector("a")!.click();
      await tick();
    });
    off();
    assert.deepEqual(moved, ["t9"]);
  });
});
