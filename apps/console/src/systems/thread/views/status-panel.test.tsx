/** Seam: systems/thread StatusPanel: collapsed summary by default, expands on tap, and unpin removes a pin. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true });
(dom.window as unknown as Record<string, unknown>).matchMedia = () => ({
  matches: true,
  addEventListener() {},
  removeEventListener() {},
  addListener() {},
  removeListener() {},
});
const mem = new Map<string, string>();
(globalThis as Record<string, unknown>).localStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };

const { StatusPanel } = await import("./status-panel.tsx");
const store = await import("../model/pin-store.ts");

let root: Root | null = null;
beforeEach(() => {
  mem.clear();
  store.resetPinStore();
});
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.innerHTML = "";
});

describe("status-panel", () => {
  it("is collapsed by default, expands on tap and unpins a pin", async () => {
    store.pin("t", { kind: "kb", id: "e1", title: "Lamp notes", pinnedBy: "owner" });
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(<StatusPanel threadId="t" context={null} feature={null} objects={[]} />);
    });
    assert.equal(host.querySelector('[data-testid="status-panel-body"]'), null);
    await act(async () => {
      (host.querySelector('[data-testid="status-panel-toggle"]') as HTMLElement).click();
    });
    assert.equal(host.querySelectorAll('[data-testid="status-pin"]').length, 1);
    await act(async () => {
      (host.querySelector('[aria-label="Unpin Lamp notes"]') as HTMLElement).click();
    });
    assert.equal(host.querySelectorAll('[data-testid="status-pin"]').length, 0);
  });
});

describe("StatusPanel frame pins", () => {
  it("lists a frame pin with a frame icon and opens it through onOpenView as kind frame", async () => {
    store.pin("t", { kind: "frame", id: "plan.html", title: "Plan", pinnedBy: "owner" });
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const opened: string[] = [];
    await act(async () => {
      root!.render(<StatusPanel threadId="t" context={null} feature={null} objects={[]} onOpenView={(k, i) => void opened.push(`${k}:${i}`)} />);
    });
    await act(async () => {
      (host.querySelector('[data-testid="status-panel-toggle"]') as HTMLElement).click();
    });
    assert.equal(host.querySelectorAll('[data-testid="status-pin-frame"]').length, 1);
    await act(async () => {
      (host.querySelector('[data-testid="status-pin"] button') as HTMLElement).click();
    });
    assert.deepEqual(opened, ["frame:plan.html"]);
  });
});

describe("StatusPanel open state and bound heading", () => {
  it("starts collapsed again on a remount of the same thread", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const el = <StatusPanel threadId="t" context={null} feature={null} objects={[]} />;
    await act(async () => {
      root!.render(el);
    });
    await act(async () => {
      (host.querySelector('[data-testid="status-panel-toggle"]') as HTMLElement).click();
    });
    act(() => root!.unmount());
    root = createRoot(host);
    await act(async () => {
      root!.render(el);
    });
    assert.equal(host.querySelector('[data-testid="status-panel-body"]'), null);
  });

  it("hides the task pin, leaves it out of the pin count and shows the feature heading that opens the feature", async () => {
    store.pin("t", { kind: "task", id: "task", pinnedBy: "agent" });
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const opened: string[] = [];
    const feature = { featureId: "work-x-F1", title: "Lamp feature", shipped: 1, total: 2, label: "1/2 done", graph: { nodes: [], edges: [] }, boundId: null };
    await act(async () => {
      root!.render(<StatusPanel threadId="t" context={null} feature={feature} boundTask="work-x-T1" objects={[]} onOpenWork={(i) => void opened.push(i)} />);
    });
    assert.match(host.querySelector('[data-testid="status-summary"]')!.textContent!, /no pins/);
    assert.ok(
      host.querySelector('[data-testid="status-summary"] [aria-label="1 of 2 tasks done"]'),
      "the summary carries the progress ring next to the task count",
    );
    await act(async () => {
      (host.querySelector('[data-testid="status-panel-toggle"]') as HTMLElement).click();
    });
    assert.equal(host.querySelectorAll('[data-testid="status-pin"]').length, 0);
    const h = host.querySelector('[data-testid="status-heading"]') as HTMLElement;
    assert.match(h.textContent!, /Lamp feature · 1\/2 done/);
    assert.ok(h.querySelector('[aria-label="1 of 2 tasks done"]'), "the heading carries the progress ring");
    await act(async () => {
      h.click();
    });
    assert.deepEqual(opened, ["work-x-F1"]);
  });

  it("falls back to the bound task as the heading without a feature, and shows none when unbound", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const opened: string[] = [];
    await act(async () => {
      root!.render(<StatusPanel threadId="t" context={null} feature={null} boundTask="work-x-T1" objects={[]} onOpenWork={(i) => void opened.push(i)} />);
    });
    await act(async () => {
      (host.querySelector('[data-testid="status-panel-toggle"]') as HTMLElement).click();
    });
    await act(async () => {
      (host.querySelector('[data-testid="status-heading"]') as HTMLElement).click();
    });
    assert.deepEqual(opened, ["work-x-T1"]);
    await act(async () => {
      root!.render(<StatusPanel threadId="t" context={null} feature={null} objects={[]} />);
    });
    assert.equal(host.querySelector('[data-testid="status-heading"]'), null);
  });

  it("hides the task list behind a Tasks toggle; a row opens its task", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const opened: string[] = [];
    const feature = {
      featureId: "work-x-F1",
      title: "Lamp feature",
      shipped: 1,
      total: 2,
      label: "1/2 done",
      graph: {
        nodes: [
          { id: "work-x-T1", label: "Wire it", kind: "task", status: "done" },
          { id: "work-x-T2", label: "Test it", kind: "task", status: "doing" },
        ],
        edges: [],
      },
      boundId: null,
    };
    await act(async () => {
      root!.render(<StatusPanel threadId="t" context={null} feature={feature as never} objects={[]} onOpenWork={(i) => void opened.push(i)} />);
    });
    await act(async () => {
      (host.querySelector('[data-testid="status-panel-toggle"]') as HTMLElement).click();
    });
    assert.equal(host.querySelector('[data-testid="status-tasks"]'), null);
    const t = host.querySelector('[data-testid="status-tasks-toggle"]') as HTMLElement;
    assert.match(t.textContent!, /Tasks \(2\)/);
    await act(async () => {
      t.click();
    });
    const rows = host.querySelectorAll('[data-testid="status-tasks"] button');
    assert.equal(rows.length, 2);
    await act(async () => {
      (rows[1] as HTMLElement).click();
    });
    assert.deepEqual(opened, ["work-x-T2"]);
  });
});

describe("StatusPanel compact", () => {
  const context = { tokens: 150_000, window: 1_000_000, startAt: 800_000, waitAt: 900_000, compactions: { count: 0 }, compacting: false };
  it("compacts from the expanded context section, and is disabled while a turn runs", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    let calls = 0;
    const render = (turnRunning: boolean) => (
      <StatusPanel
        threadId="t"
        context={context}
        feature={null}
        objects={[]}
        turnRunning={turnRunning}
        onCompact={async () => {
          calls++;
        }}
      />
    );
    await act(async () => {
      root!.render(render(true));
    });
    await act(async () => {
      (host.querySelector('[data-testid="status-panel-toggle"]') as HTMLElement).click();
    });
    const btn = () => host.querySelector('[aria-label="Compact the context"]') as HTMLButtonElement;
    assert.equal(btn().disabled, true);
    await act(async () => {
      root!.render(render(false));
    });
    await act(async () => {
      btn().click();
    });
    assert.equal(calls, 1);
  });
});

describe("StatusPanel strip", () => {
  it("shows the task chip and every pin together without opening the panel, each with a close that hides or unpins", async () => {
    store.pin("t", { kind: "checklist", id: "c1", title: "Ship list", pinnedBy: "agent" });
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    let hidden = 0;
    await act(async () => {
      root!.render(
        <StatusPanel
          threadId="t"
          context={null}
          feature={null}
          objects={[]}
          boundTask="work-x-T1"
          boundTitle="Fix the lamp"
          onHideTask={() => void hidden++}
        />,
      );
    });
    assert.equal(host.querySelector('[data-testid="status-panel-body"]'), null);
    assert.match(host.querySelector('[data-testid="status-task"]')!.textContent!, /Fix the lamp/);
    assert.match(host.querySelector('[data-testid="status-pin"]')!.textContent!, /Ship list/);
    await act(async () => {
      (host.querySelector('[aria-label="Hide task Fix the lamp"]') as HTMLElement).click();
    });
    assert.equal(hidden, 1);
    await act(async () => {
      (host.querySelector('[aria-label="Unpin Ship list"]') as HTMLElement).click();
    });
    assert.equal(host.querySelectorAll('[data-testid="status-pin"]').length, 0);
  });
});
