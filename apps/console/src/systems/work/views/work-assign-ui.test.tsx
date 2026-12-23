import { mountView, tick, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";

const { WorkPage } = await import("./index.tsx");

afterEach(unmountView);

const row = (o: { id: string; title: string; kind: string; stage: string } & Record<string, unknown>) => ({ dependsOn: [] as string[], domain: "alpha", ...o });
const INIT = "work-alpha-Init001";
const FEAT = "work-alpha-Feat001";
const FEAT2 = "work-alpha-Feat002";
const TASK = "work-alpha-Task001";
const items = () => [
  row({ id: INIT, title: "Launch", kind: "initiative", stage: "plan" }),
  row({ id: FEAT, title: "Ship the console", kind: "feature", stage: "in_build", partOf: INIT, assignee: "wolf1" }),
  row({ id: TASK, title: "Write tests", kind: "task", stage: "in_build", partOf: FEAT }),
  row({ id: FEAT2, title: "Second feature", kind: "feature", stage: "plan", partOf: INIT }),
];

function api(opts: { refuse?: boolean; moveReassigned?: unknown } = {}) {
  const calls: string[] = [];
  const a = {
    workspaces: { list: async () => ({ items: [{ id: "alpha", name: "alpha", label: "Alpha" }], next: null }) },
    wolves: {
      list: async () => ({
        items: [
          { name: "wolf1", status: "up" },
          { name: "wolf2", status: "up" },
        ],
        next: null,
      }),
    },
    work: {
      list: async () => ({ items: items(), next: null }),
      listRequests: async () => ({ requests: [] }),
      get: async () => ({ item: items()[1], body: "", etag: "1.1" }),
      getRecord: async () => {
        throw Object.assign(new Error("none"), { code: "not_found" });
      },
      update: async (x: { path: { id: string }; body: unknown }) => {
        calls.push(`${x.path.id} ${JSON.stringify(x.body)}`);
        if (opts.refuse) throw Object.assign(new Error("hub says no"), { code: "conflict" });
        return { item: items()[1], etag: "1.2", reassigned: opts.moveReassigned };
      },
    },
  };
  return { a, calls };
}
const q = (host: Element, id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const press = async (el: HTMLElement) => {
  await act(async () => {
    el.click();
    await tick();
  });
};
/** Opens a menu trigger by keyboard (Radix opens on Enter); the menu is portalled to the body. */
const pop = async (el: HTMLElement) =>
  act(async () => {
    const e = new window.Event("keydown", { bubbles: true, cancelable: true });
    Object.assign(e, { key: "Enter" });
    el.dispatchEvent(e);
    await tick();
  });
const opt = (id: string) => document.body.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const open = async (m: Awaited<ReturnType<typeof mountView>>) => {
  await press(q(m.host, `work-toggle-${INIT}`)!);
};

describe("Work assignee menu", () => {
  it("lists the other wolves and assigns the pick through the hub", async () => {
    const { a, calls } = api();
    const m = await mountView(<WorkPage />, { hash: "#/work", api: a });
    await open(m);
    await pop(q(m.host, `work-assignee-${FEAT}`)!);
    assert.equal(opt(`work-assignee-option-${FEAT}-wolf1`), null, "the current wolf is left out");
    await press(opt(`work-assignee-option-${FEAT}-wolf2`)!);
    assert.deepEqual(calls, [`${FEAT} {"assignee":"wolf2"}`]);
  });

  it("shows the hub's refusal under the row and keeps the assignee", async () => {
    const { a } = api({ refuse: true });
    const m = await mountView(<WorkPage />, { hash: "#/work", api: a });
    await open(m);
    await pop(q(m.host, `work-assignee-${FEAT}`)!);
    await press(opt(`work-assignee-option-${FEAT}-wolf2`)!);
    assert.equal(q(m.host, `work-assignee-error-${FEAT}`)!.textContent, "hub says no");
    assert.match(q(m.host, `work-assignee-${FEAT}`)!.textContent ?? "", /wolf1/);
  });

  it("offers no menu on a feature's child task", async () => {
    const { a } = api();
    const m = await mountView(<WorkPage />, { hash: "#/work", api: a });
    await open(m);
    await press(q(m.host, `work-toggle-${FEAT}`)!);
    assert.equal(q(m.host, `work-assignee-${TASK}`)!.tagName, "SPAN");
  });
});

describe("Work drag-move and Undo", () => {
  it("a drop on a feature moves the task, the toast names the handoff and Undo moves it back", async () => {
    const { a, calls } = api({ moveReassigned: [{ id: TASK, from: null, to: "wolf2" }] });
    const m = await mountView(<WorkPage />, { hash: "#/work", api: a });
    await open(m);
    await press(q(m.host, `work-toggle-${FEAT}`)!);
    const drag = (el: HTMLElement, type: string) =>
      act(async () => {
        el.dispatchEvent(new (globalThis as any).window.Event(type, { bubbles: true, cancelable: true }));
        await tick();
      });
    await drag(q(m.host, `work-row-${TASK}`)!, "dragstart");
    await drag(q(m.host, `work-row-${FEAT2}`)!, "drop");
    assert.deepEqual(calls, [`${TASK} {"moveTo":"${FEAT2}"}`]);
    assert.equal(q(m.host, "work-move-toast-msg")!.textContent, "Moved Write tests to Second feature and assigned to wolf2");
    await press(q(m.host, "work-move-undo")!);
    assert.equal(calls[1], `${TASK} {"moveTo":"${FEAT}"}`);
    assert.equal(q(m.host, "work-move-toast-msg")!.textContent, "Move undone");
  });
});
