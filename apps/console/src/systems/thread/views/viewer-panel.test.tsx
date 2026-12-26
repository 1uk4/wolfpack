/** Seam: systems/thread ViewerPanel (TH-22.1, 22.4, 22.10, TH-20.39): header controls, readers by kind, unknown kind, frame gap, pin toggle. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
const mem = new Map<string, string>();
const localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
};
Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true, localStorage });
(dom.window as unknown as Record<string, unknown>).localStorage = localStorage;
(dom.window as unknown as Record<string, unknown>).matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });

const { ViewerPanel } = await import("./viewer-panel.tsx");
const vs = await import("../../../shared/viewer/viewer-store.ts");
const pins = await import("../model/pin-store.ts");

const Work = ({ id, onTitle, onOpen }: { id: string; onTitle(t: string): void; onOpen(d: { kind: string; id: string }): void }) => {
  React.useEffect(() => onTitle(`Work ${id}`), [id, onTitle]);
  return (
    <button type="button" data-testid="child" onClick={() => onOpen({ kind: "work", id: "child" })}>
      reader {id}
    </button>
  );
};
const readers = { work: Work } as never;

let root: Root | null = null;
beforeEach(() => {
  mem.clear();
  vs.resetViewerCache();
  pins.resetPinStore();
});
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.innerHTML = "";
});
async function show(objects?: unknown[]): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(<ViewerPanel wolf="w" threadId="w/t" readers={readers} {...(objects ? { objects: objects as never } : {})} />);
  });
  return host;
}
const q = (h: HTMLElement, id: string) => h.querySelector(`[data-testid='${id}']`) as HTMLElement | null;
const click = (el: Element | null) =>
  act(async () => {
    (el as HTMLElement).click();
  });

describe("viewer-panel", () => {
  it("a show_view card opens its object in the viewer through the panel host (TH-08.4)", async () => {
    const { ViewCard } = await import("./view-card.tsx");
    const { registerPanelProvider } = await import("../model/panel-host.ts");
    const opened: unknown[] = [];
    const off = registerPanelProvider({ available: (id) => id === "viewer", open: (id, props) => void opened.push([id, props]) });
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(<ViewCard data={{ kind: "kb", id: "kb-x", title: "The note" }} />);
    });
    assert.match(host.textContent ?? "", /Opened The note/);
    await click(q(host, "view-card"));
    off();
    assert.deepEqual(opened, [["viewer", { kind: "kb", id: "kb-x", title: "The note" }]]);
  });

  it("on a phone the full-screen frame viewer keeps its close button below the status-bar inset and closes on tap", async () => {
    const mq = (dom.window as unknown as { matchMedia: unknown }).matchMedia;
    (dom.window as unknown as Record<string, unknown>).matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    try {
      vs.openView("w", "w/t", { kind: "frame", id: "plans/a.html", wolf: "w", rev: 1 });
      const host = await show();
      assert.match(q(host, "viewer-header")!.className, /\bpt-safe\b/);
      assert.match(q(host, "viewer-header")!.className, /pl-\[max\(0\.25rem,var\(--safe-left\)\)\]/);
      assert.match(q(host, "viewer-panel")!.className, /\bpb-safe\b/);
      assert.equal(q(host, "viewer-close")!.getAttribute("aria-label"), "Close viewer");
      await click(q(host, "viewer-close"));
      assert.equal(q(host, "viewer-panel"), null);
    } finally {
      (dom.window as unknown as Record<string, unknown>).matchMedia = mq;
    }
  });

  it("draws nothing while closed", async () => {
    const host = await show();
    assert.equal(q(host, "viewer-panel"), null);
  });

  it("shows the reader of the top view with the title it reports, pushes a child with Back, and closes", async () => {
    vs.openView("w", "w/t", { kind: "work", id: "a" });
    const host = await show();
    assert.equal(q(host, "viewer-title")?.textContent, "Work a");
    assert.equal(q(host, "viewer-back"), null);
    await click(q(host, "child"));
    assert.equal(q(host, "viewer-title")?.textContent, "Work child");
    await click(q(host, "viewer-back"));
    assert.equal(q(host, "viewer-title")?.textContent, "Work a");
    await click(q(host, "viewer-close"));
    assert.equal(q(host, "viewer-panel"), null);
  });

  it("Esc closes the panel", async () => {
    vs.openView("w", "w/t", { kind: "work", id: "a" });
    const host = await show();
    await act(async () => {
      window.dispatchEvent(Object.assign(new dom.window.Event("keydown", { cancelable: true }), { key: "Escape" }) as never);
    });
    assert.equal(q(host, "viewer-panel"), null);
  });

  it("says No viewer for kind X for an unknown kind, and shows frames as unavailable without a frame read", async () => {
    vs.openView("w", "w/t", { kind: "zzz", id: "a" });
    const host = await show();
    assert.match(host.textContent ?? "", /No viewer for kind zzz/);
    await act(async () => {
      vs.openView("w", "w/t", { kind: "frame", id: "x.html" });
    });
    assert.match(host.textContent ?? "", /cannot show frames/);
  });

  it("the pin button pins the shown view with its title and unpins it again", async () => {
    vs.openView("w", "w/t", { kind: "work", id: "a" });
    const host = await show();
    await click(q(host, "viewer-pin"));
    assert.deepEqual(pins.getPinnedViews("w/t"), [{ kind: "work", id: "a", title: "Work a" }]);
    assert.equal(q(host, "viewer-pin")?.getAttribute("aria-pressed"), "true");
    await click(q(host, "viewer-pin"));
    assert.deepEqual(pins.getPinnedViews("w/t"), []);
  });

  it("a frame is read through readFrame and drawn in a script-only sandboxed iframe; a failed read shows a plain message", async () => {
    vs.openView("w", "w/t", { kind: "frame", id: "plans/a.html", wolf: "w", rev: 1 });
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const paths: string[] = [];
    const ok = async (p: string) => {
      paths.push(p);
      return new Blob(["<h1>hi</h1>"], { type: "text/html" });
    };
    await act(async () => {
      root!.render(<ViewerPanel wolf="w" threadId="w/t" readers={readers} readFrame={ok} />);
    });
    const f = q(host, "frame-iframe") as HTMLIFrameElement;
    const doc = f.getAttribute("srcDoc") ?? "";
    assert.ok(doc.includes("<h1>hi</h1>"), "frame html kept");
    assert.ok(doc.includes("data-wolfpack-frame-image"), "frame-image injection present");
    assert.equal(f.getAttribute("sandbox"), "allow-scripts");
    assert.deepEqual(paths, ["plans/a.html"]);
    const gone = async () => {
      throw Object.assign(new Error("x"), { code: "not_found" });
    };
    await act(async () => {
      root!.render(<ViewerPanel wolf="w" threadId="w/t" readers={readers} readFrame={gone} />);
    });
    assert.match(q(host, "frame-error")!.textContent ?? "", /no longer exists/);
  });

  it("draws checklist, decision and graph pins from the thread's objects, and says so when one is gone", async () => {
    const objs = [
      { type: "checklist", objectId: "c1", rev: 2, pinRev: 0, recency: 1, data: { title: "Today", items: [{ id: "a", label: "Buy milk", state: "todo" }] } },
      {
        type: "decision",
        objectId: "d1",
        rev: 1,
        pinRev: 0,
        recency: 2,
        data: { title: "Which db?", options: [{ id: "p", label: "Postgres" }], chosen: "p", rationale: "Familiar" },
      },
      {
        type: "graph",
        objectId: "g1",
        rev: 1,
        pinRev: 0,
        recency: 3,
        data: { nodes: [{ id: "n", label: "Node one", kind: "step", status: "todo" }], edges: [] },
      },
    ];
    vs.openView("w", "w/t", { kind: "checklist", id: "c1" });
    const h = await show(objs);
    assert.match(h.textContent ?? "", /Buy milk/);
    assert.equal(h.textContent?.includes("No viewer"), false);
    await act(async () => {
      vs.openView("w", "w/t", { kind: "decision", id: "d1" });
    });
    assert.match(h.textContent ?? "", /Which db\?/);
    await act(async () => {
      vs.openView("w", "w/t", { kind: "graph", id: "g1" });
    });
    assert.ok(q(h, "plan-graph-card"));
    await act(async () => {
      vs.openView("w", "w/t", { kind: "checklist", id: "gone" });
    });
    assert.match(q(h, "viewer-object-missing")?.textContent ?? "", /isn't in this thread any more/);
  });
});
