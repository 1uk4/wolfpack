import { mountView, tick, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";

const { WorkPage } = await import("./index.tsx");

afterEach(unmountView);

const row = (o: { id: string; title: string; kind: string; stage: string } & Record<string, unknown>) => ({ dependsOn: [] as string[], domain: "alpha", ...o });
const INIT = "work-alpha-Init001";
const FEAT = "work-alpha-Feat001";
const items = () => [
  row({ id: INIT, title: "Launch", kind: "initiative", stage: "plan" }),
  row({ id: FEAT, title: "Ship the console", kind: "feature", stage: "shipped", partOf: INIT }),
  row({ id: "work-alpha-Task001", title: "Write tests", kind: "task", stage: "shipped", partOf: FEAT }),
];

function api(threads: unknown[], patch: Record<string, unknown> = {}) {
  const created: unknown[] = [];
  const a = {
    workspaces: { list: async () => ({ items: [{ id: "alpha", name: "alpha", label: "Alpha" }], next: null }) },
    wolves: {
      list: async () => ({
        items: [
          { name: "wolf1", status: "online" },
          { name: "wolf2", status: "online" },
        ],
        next: null,
      }),
    },
    threads: {
      list: async () => ({ items: threads, next: null }),
      create: async (x: unknown) => {
        created.push(x);
        return { id: "t-new" };
      },
    },
    work: {
      list: async () => ({ items: items(), next: null }),
      listRequests: async () => ({ requests: [] }),
      get: async () => ({ item: { ...items()[1], ...patch }, body: "", etag: "1.1" }),
      update: () => new Promise(() => {}),
      getRecord: async () => {
        throw Object.assign(new Error("none"), { code: "not_found" });
      },
      graduationStatus: async () => ({ state: "none" }),
    },
  };
  return { a, created };
}
const q = (host: Element, id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;

async function reassign(host: Element, wolf: string) {
  const fire = (el: Element, e: Event) => act(async () => (el.dispatchEvent(e), await tick()));
  const Ev = (globalThis as unknown as { window: { Event: typeof Event } }).window.Event;
  const init = { bubbles: true, cancelable: true };
  await fire(q(host, "work-wolf-trigger")!, Object.assign(new Ev("keydown", init), { key: "Enter" }));
  const other = [...document.body.querySelectorAll('[role="menuitemradio"]')].find((e) => e.textContent?.trim() === wolf)!;
  await fire(other, Object.assign(new Ev("click", init), { button: 0 }));
}

describe("Work and threads", () => {
  it("a feature's thread button creates the thread on that wolf", async () => {
    const { a, created } = api([]);
    const m = await mountView(<WorkPage />, { hash: `#/work?id=${FEAT}`, api: a });
    await act(async () => {
      q(m.host, "feature-thread-wolf2")!.click();
      await tick();
    });
    assert.deepEqual(created, [{ body: { kind: "feature", workItemId: FEAT, wolf: "wolf2" } }]);
  });

  it("an assigned feature offers a new thread only on the assigned wolf", async () => {
    const { a } = api([], { assignee: "wolf2" });
    const m = await mountView(<WorkPage />, { hash: `#/work?id=${FEAT}`, api: a });
    assert.equal(q(m.host, "feature-thread-wolf1") !== null, false);
    assert.equal(q(m.host, "feature-thread-wolf2")!.hasAttribute("disabled"), false);
  });

  it("while a reassignment is saving no new thread can be created, and an existing thread stays usable", async () => {
    const { a } = api([{ id: "t1", wolf: "wolf1", kind: "feature", title: "f", boundWorkItem: FEAT, status: "idle" }], { assignee: "wolf2" });
    const m = await mountView(<WorkPage />, { hash: `#/work?id=${FEAT}`, api: a });
    await reassign(m.host, "wolf1");
    assert.equal(q(m.host, "feature-thread-wolf2")!.hasAttribute("disabled"), true);
    assert.equal(q(m.host, "feature-thread-wolf1")!.hasAttribute("disabled"), false);
  });

  it("a failed reassignment enables the assignee's new-thread button again", async () => {
    const { a } = api([], { assignee: "wolf2" });
    let refuse = (): void => {};
    a.work.update = () =>
      new Promise((_, reject) => {
        refuse = () => reject(new Error("refused"));
      });
    const m = await mountView(<WorkPage />, { hash: `#/work?id=${FEAT}`, api: a });
    await reassign(m.host, "wolf1");
    assert.equal(q(m.host, "feature-thread-wolf2")!.hasAttribute("disabled"), true);
    await act(async () => (refuse(), await tick()));
    assert.equal(q(m.host, "feature-thread-wolf2")!.hasAttribute("disabled"), false);
  });

  const existing = { id: "t1", wolf: "wolf1", kind: "feature", title: "f", boundWorkItem: FEAT, status: "idle" };
  const mountFeature = async (list: () => Promise<unknown>) => {
    const { a } = api([]);
    a.threads.list = list as typeof a.threads.list;
    return mountView(<WorkPage />, { hash: `#/work?id=${FEAT}`, api: a, settle: false });
  };
  const down = async (): Promise<never> => {
    throw new Error("down");
  };
  const settle = () => act(async () => tick());

  it("offers no new thread while the thread list is loading", async () => {
    const m = await mountFeature(() => new Promise(() => {}));
    await act(async () => tick(50, { settle: false }));
    assert.ok(m.host.textContent!.includes("Ship the console"));
    assert.equal(q(m.host, "feature-thread-wolf2") !== null, false);
  });

  it("a failed thread list shows a retry instead of a new-thread button", async () => {
    let fail = true;
    const m = await mountFeature(async () => (fail ? down() : { items: [], next: null }));
    await settle();
    assert.equal(q(m.host, "feature-thread-wolf2") !== null, false);
    const retry = [...q(m.host, "open-feature-thread")!.querySelectorAll("button")].find((b) => b.textContent === "Retry")!;
    fail = false;
    await act(async () => (retry.click(), await tick()));
    assert.equal(q(m.host, "feature-thread-wolf2")!.getAttribute("data-thread-state"), "none");
  });

  it("offers a new thread on each wolf once an empty thread list has loaded", async () => {
    const m = await mountFeature(async () => ({ items: [], next: null }));
    await settle();
    assert.equal(q(m.host, "feature-thread-wolf1")!.getAttribute("data-thread-state"), "none");
    assert.equal(q(m.host, "feature-thread-wolf2")!.getAttribute("data-thread-state"), "none");
  });

  it("keeps the buttons from earlier data when a refetch fails", async () => {
    let fail = false;
    const m = await mountFeature(async () => (fail ? down() : { items: [existing], next: null }));
    await settle();
    fail = true;
    await act(async () => (await m.queryClient.invalidateQueries(), await tick()));
    assert.equal(q(m.host, "feature-thread-wolf1")!.getAttribute("data-thread-state"), "open");
    assert.equal(q(m.host, "feature-thread-wolf2")!.getAttribute("data-thread-state"), "none");
  });

  it("Graduate says the thread check failed, and pressing it retries the list instead of graduating", async () => {
    const { a } = api([]);
    let fail = true;
    let previews = 0;
    a.threads.list = async () => (fail ? down() : { items: [], next: null });
    Object.assign(a.work, { previewGraduation: async () => (previews++, {}) });
    const m = await mountView(<WorkPage />, { hash: "#/work", api: a });
    await act(async () => (q(m.host, `work-toggle-${INIT}`)!.click(), await tick()));
    const b = () => q(m.host, `work-graduate-${FEAT}`)!;
    assert.equal(b().hasAttribute("disabled"), false);
    assert.match(b().getAttribute("aria-label") ?? "", /could not check running threads/i);
    assert.match(b().getAttribute("title") ?? "", /could not check running threads/i);
    assert.match(b().textContent ?? "", /Retry check/);
    fail = false;
    await act(async () => (b().click(), await tick()));
    assert.equal(previews, 0);
    assert.equal(b().getAttribute("aria-label"), null);
    await act(async () => (b().click(), await tick()));
    assert.equal(previews, 1);
  });

  it("Graduate on a task does not wait for the thread list", async () => {
    const { a } = api([], { kind: "task", stage: "shipped", partOf: undefined });
    a.threads.list = () => new Promise(() => {});
    const m = await mountView(<WorkPage />, { hash: `#/work?id=${FEAT}`, api: a, settle: false });
    await act(async () => tick(80, { settle: false }));
    assert.equal(q(m.host, "work-detail-graduate")!.hasAttribute("disabled"), false);
  });

  it("Graduate is disabled while a thread on the feature is busy, and enabled when idle", async () => {
    const run = async (status: string) => {
      const { a } = api([{ id: "t1", wolf: "wolf1", kind: "feature", title: "f", boundWorkItem: FEAT, status }]);
      const m = await mountView(<WorkPage />, { hash: "#/work", api: a });
      await act(async () => {
        q(m.host, `work-toggle-${INIT}`)!.click();
        await tick();
      });
      const b = q(m.host, `work-graduate-${FEAT}`) as HTMLButtonElement;
      const out = b.hasAttribute("disabled");
      unmountView();
      return out;
    };
    assert.equal(await run("busy"), true);
    assert.equal(await run("idle"), false);
  });
});
