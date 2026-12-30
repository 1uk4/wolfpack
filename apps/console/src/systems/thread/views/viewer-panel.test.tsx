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

  describe("full screen", () => {
    const toggle = (h: HTMLElement) => q(h, "viewer-full");
    const panel = (h: HTMLElement) => q(h, "viewer-panel")!;
    const escape = (target: EventTarget) =>
      act(async () => {
        target.dispatchEvent(Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Escape" }) as never);
      });
    const readFrame = async () => new Blob(["<h1>hi</h1>"], { type: "text/html" });
    async function frame(mode: "visible" | "hidden" = "visible") {
      const host = document.createElement("div");
      document.body.appendChild(host);
      root = createRoot(host);
      const render = (m: "visible" | "hidden") =>
        act(async () => {
          root!.render(
            <React.Activity mode={m}>
              <ViewerPanel wolf="w" threadId="w/t" readers={readers} readFrame={readFrame} />
            </React.Activity>,
          );
        });
      vs.openView("w", "w/t", { kind: "frame", id: "a.html", wolf: "w", rev: 1 });
      await render(mode);
      return { host, render };
    }

    it("covers the window and returns at the previous width, keeping the same iframe under the same parent", async () => {
      const { writeViewerWidth } = await import("../model/viewer-width.ts");
      writeViewerWidth(localStorage as never, 600);
      const { host } = await frame();
      const iframe = q(host, "frame-iframe")!;
      const parent = iframe.parentElement;
      assert.equal(panel(host).style.width, "600px");
      assert.equal(toggle(host)!.getAttribute("aria-label"), "Full screen");
      await click(toggle(host));
      assert.equal(toggle(host)!.getAttribute("aria-label"), "Back to two panes");
      assert.equal(panel(host).getAttribute("data-full"), "true");
      assert.ok(!panel(host).style.width, "no fixed width in full screen");
      assert.equal(q(host, "viewer-placeholder")!.style.width, "600px", "the chat column does not reflow");
      assert.equal(q(host, "viewer-resize"), null);
      assert.equal(q(host, "frame-iframe") === iframe, true, "same iframe element");
      assert.equal(iframe.parentElement === parent, true, "iframe not moved");
      await click(toggle(host));
      assert.equal(panel(host).getAttribute("data-full"), null);
      assert.equal(panel(host).style.width, "600px");
      assert.equal(q(host, "viewer-placeholder"), null);
      assert.equal(q(host, "frame-iframe") === iframe, true);
    });

    it("Escape leaves full screen and keeps the panel, after anything opened on top of it", async () => {
      const { pushEscLayer } = await import("../../../shared/ui/dismiss.ts");
      const { host } = await frame();
      await click(toggle(host));
      let onTop = 0;
      const pop = pushEscLayer(() => void onTop++);
      await escape(document);
      pop();
      assert.equal(onTop, 1);
      assert.equal(panel(host).getAttribute("data-full"), "true");
      await escape(document);
      assert.equal(panel(host).getAttribute("data-full"), null);
      await escape(window);
      assert.equal(q(host, "viewer-panel"), null, "the next Escape closes the panel as before");
    });

    it("ends when the panel is closed or the thread is left", async () => {
      const { host, render } = await frame();
      await click(toggle(host));
      await click(q(host, "viewer-close"));
      await act(async () => {
        vs.openView("w", "w/t", { kind: "work", id: "a" });
      });
      assert.equal(panel(host).getAttribute("data-full"), null);
      await click(toggle(host));
      await render("hidden");
      await render("visible");
      assert.equal(panel(host).getAttribute("data-full"), null);
    });

    it("is not offered on a phone, where the panel already covers the screen", async () => {
      const win = dom.window as unknown as { matchMedia: unknown };
      const mq = win.matchMedia;
      win.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
      try {
        const { host } = await frame();
        assert.ok(panel(host));
        assert.equal(toggle(host), null);
      } finally {
        win.matchMedia = mq;
      }
    });

    it("stays off after the window shrinks to a phone and widens again", async () => {
      const win = dom.window as unknown as { matchMedia: unknown };
      const mq = win.matchMedia;
      const media = { matches: true };
      const subs = new Set<() => void>();
      win.matchMedia = () => ({
        get matches() {
          return media.matches;
        },
        addEventListener: (_: string, f: () => void) => subs.add(f),
        removeEventListener: (_: string, f: () => void) => subs.delete(f),
      });
      const resize = (wide: boolean) =>
        act(async () => {
          media.matches = wide;
          for (const f of subs) f();
        });
      try {
        const { host } = await frame();
        await click(toggle(host));
        await resize(false);
        await resize(true);
        assert.equal(panel(host).getAttribute("data-full"), null);
      } finally {
        win.matchMedia = mq;
      }
    });

    /** A panel between an app header and a sidebar, as the console nests it; `outside` is what the panel covers. */
    async function inApp() {
      const app = document.createElement("div");
      app.innerHTML = "<nav></nav><main><header></header><aside inert></aside><div></div></main>";
      document.body.appendChild(app);
      const main = app.querySelector("main")!;
      const mount = main.querySelector("div")!;
      root = createRoot(mount);
      const render = (mode: "visible" | "hidden", threadId = "w/t") =>
        act(async () => {
          root!.render(
            <React.Activity mode={mode}>
              <ViewerPanel wolf="w" threadId={threadId} readers={readers} readFrame={readFrame} />
            </React.Activity>,
          );
        });
      vs.openView("w", "w/t", { kind: "frame", id: "a.html", wolf: "w", rev: 1 });
      await render("visible");
      const inert = () => ["nav", "header", "aside:not([data-testid])"].map((sel) => app.querySelector(sel)!.hasAttribute("inert"));
      return { app, main, mount, render, inert };
    }

    it("makes everything outside the panel unreachable and restores exactly that", async () => {
      const { app, main, mount, render, inert } = await inApp();
      let focused = 0;
      const enter = async () => {
        (toggle(mount) as HTMLElement).focus = () => void focused++;
        await click(toggle(mount));
      };
      const outer = document.createElement("div");
      document.body.appendChild(outer);
      await enter();
      assert.deepEqual(inert(), [true, true, true]);
      assert.ok(panel(mount).closest("[inert]") === null);
      assert.equal(outer.hasAttribute("inert"), false, "body-level siblings of the app are left alone");
      assert.equal(focused, 1);
      const late = main.appendChild(document.createElement("div"));
      const portal = document.body.appendChild(document.createElement("div"));
      await act(async () => new Promise((r) => setTimeout(r, 0)));
      assert.equal(late.hasAttribute("inert"), true, "content that appears underneath is covered too");
      assert.equal(portal.hasAttribute("inert"), false, "a portal opened from the panel stays usable");
      await click(toggle(mount));
      assert.deepEqual(inert(), [false, false, true], "what was already inert stays so");
      assert.equal(late.hasAttribute("inert"), false, "late content is restored");
      assert.equal(focused, 2);
      await enter();
      await escape(document);
      assert.deepEqual(inert(), [false, false, true]);
      assert.ok(focused >= 4, "Escape puts focus back on the toggle");
      await enter();
      await click(q(mount, "viewer-close"));
      assert.deepEqual(inert(), [false, false, true], "closing restores");
      await act(async () => {
        vs.openView("w", "w/t", { kind: "frame", id: "a.html", wolf: "w", rev: 1 });
      });
      await enter();
      await render("hidden");
      assert.deepEqual(inert(), [false, false, true], "leaving the page restores");
      await render("visible");
      await enter();
      await render("visible", "w/other");
      assert.deepEqual(inert(), [false, false, true], "changing thread restores");
      await render("visible");
      await enter();
      act(() => root!.unmount());
      root = null;
      assert.deepEqual(inert(), [false, false, true], "unmount restores");
      assert.ok(app && main);
    });

    it("keeps the find shortcut from opening a find bar underneath", async () => {
      const { useThreadFind } = await import("./use-thread-find.ts");
      const Probe = () => <p data-testid="find">{String(useThreadFind([], () => {}).open)}</p>;
      const host = document.createElement("div");
      document.body.appendChild(host);
      root = createRoot(host);
      vs.openView("w", "w/t", { kind: "work", id: "a" });
      await act(async () => {
        root!.render(
          <>
            <Probe />
            <ViewerPanel wolf="w" threadId="w/t" readers={readers} />
          </>,
        );
      });
      const find = () =>
        act(async () => {
          document.dispatchEvent(Object.assign(new dom.window.Event("keydown", { cancelable: true }), { key: "f", metaKey: true }) as never);
        });
      await click(toggle(host));
      await find();
      assert.equal(q(host, "find")!.textContent, "false");
      await click(toggle(host));
      await find();
      assert.equal(q(host, "find")!.textContent, "true");
    });
  });
});
