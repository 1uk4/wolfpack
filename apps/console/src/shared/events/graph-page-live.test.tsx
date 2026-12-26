/**
 * The graph page over a fake client and the real event hub: once the graph has loaded, the hub is opened asking for activity frames
 * (activity: true), and it stops asking when the page unmounts.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
const ctx = new Proxy({}, { get: (_t, p) => (p === "getImageData" ? () => ({ data: [10, 20, 30, 255] }) : () => undefined), set: () => true });
const makeElement = dom.document.createElement.bind(dom.document);
dom.document.createElement = ((tag: string) => {
  const el = makeElement(tag) as unknown as Record<string, unknown>;
  if (tag.toLowerCase() === "canvas") {
    el.getContext = () => ctx;
    Object.defineProperty(el, "clientWidth", { get: () => 800 });
    Object.defineProperty(el, "clientHeight", { get: () => 600 });
    el.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600 });
  }
  return el;
}) as typeof dom.document.createElement;
await import("d3-force");
Object.assign(globalThis, {
  window: Object.assign(dom.window, { devicePixelRatio: 1, location: { hash: "" } }),
  document: dom.document,
  Element: dom.window.Element,
  HTMLElement: dom.window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
  requestAnimationFrame: () => 0,
  cancelAnimationFrame: () => {},
  Path2D: class {},
  SVGElement: class {},
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
  getComputedStyle: () => ({ getPropertyValue: () => "#336699", fontFamily: "sans-serif" }),
});

const { GraphPage } = await import("../../systems/graph/views/graph-page.tsx");
const { QueryClientProvider } = await import("@tanstack/react-query");
const { createQueryClient } = await import("../query/query-client.ts");
const { RuntimeContext } = await import("../app/app.tsx");
const { EventHubProvider } = await import("./index.ts");
const { createEventHub } = await import("./hub.ts");

const kb = {
  nodes: [
    { id: "dom:a", kind: "domain", label: "a", depth: 0 },
    { id: "dom:b", kind: "domain", label: "b", depth: 0 },
  ],
  edges: [],
  layers: { archivedWork: false, denTopics: false },
  domain: null,
  domains: [],
  generated: "2026-01-01T00:00:00Z",
};

let root: Root | null = null;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = "";
});

describe("graph page live overlay", () => {
  it("opens the hub asking for activity frames once the graph has loaded, and stops asking on unmount", async () => {
    const opens: Array<{ types: string; activity: boolean }> = [];
    const hub = createEventHub({
      open: (a) => {
        opens.push({ types: a.types, activity: a.activity });
        return {
          async *[Symbol.asyncIterator]() {
            await new Promise<void>((r) => a.signal.addEventListener("abort", () => r(), { once: true }));
          },
        };
      },
    });
    const prefs = new Map<string, unknown>();
    const rt = {
      hub,
      connection: { get: () => ({ status: "connected" }), subscribe: () => () => {} },
      client: {
        api: { kb: { graph: async () => kb }, graph: { get: async () => ({ nodes: [], edges: [] }) } },
        prefs: {
          read: async (k: string) => ({ value: prefs.get(k) ?? null }),
          write: async (k: string, v: unknown) => {
            prefs.set(k, v);
          },
        },
      },
    };
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () =>
      root!.render(
        <QueryClientProvider client={createQueryClient({ queries: { retry: false, gcTime: 0 } })}>
          <RuntimeContext.Provider value={rt as never}>
            <EventHubProvider hub={hub}>
              <GraphPage />
            </EventHubProvider>
          </RuntimeContext.Provider>
        </QueryClientProvider>,
      ),
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    assert.ok(document.querySelector("canvas"), "the map is drawn");
    assert.equal(opens.at(-1)?.activity, true, `last open: ${JSON.stringify(opens)}`);
    assert.equal(hub.activeTopics().includes("pack.activity"), true);
    await act(async () => root!.unmount());
    root = null;
    assert.equal(hub.activeTopics().includes("pack.activity"), false);
    hub.close();
  });

  it("seeds an idle feature thread from the frame's thread list when no AttachedThreadProvider is above the page", async () => {
    const { LiveOverlay } = await import("../../systems/graph/views/canvas/live-overlay.ts");
    const proto = LiveOverlay.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
    const real = proto.dispatch!;
    const sent: Array<{ type: string; threads?: Array<{ wolf: string; id: string }> }> = [];
    proto.dispatch = function (this: unknown, ...args: unknown[]) {
      const a = args[0] as { type: string; threads?: Array<{ wolf: string; id: string }> };
      sent.push(a);
      return real.call(this, a);
    };
    const hub = createEventHub({
      open: (a) => ({
        async *[Symbol.asyncIterator]() {
          await new Promise<void>((r) => a.signal.addEventListener("abort", () => r(), { once: true }));
        },
      }),
    });
    const rt = {
      hub,
      connection: { get: () => ({ status: "connected" }), subscribe: () => () => {} },
      client: {
        api: {
          kb: { graph: async () => kb },
          graph: { get: async () => ({ nodes: [], edges: [] }) },
          threads: {
            list: async () => ({
              items: [{ id: "alpha/feature-work-wolfpack-X", wolf: "alpha", title: "X feature", kind: "feature", status: "idle", closed: false }],
            }),
          },
          wolves: { list: async () => ({ items: [{ name: "alpha", state: "online", color: "teal" }] }) },
        },
        prefs: { read: async () => ({ value: null }), write: async () => {} },
      },
    };
    try {
      root = createRoot(document.body.appendChild(document.createElement("div")));
      await act(async () =>
        root!.render(
          <QueryClientProvider client={createQueryClient({ queries: { retry: false, gcTime: 0 } })}>
            <RuntimeContext.Provider value={rt as never}>
              <EventHubProvider hub={hub}>
                <GraphPage />
              </EventHubProvider>
            </RuntimeContext.Provider>
          </QueryClientProvider>,
        ),
      );
      await act(async () => {
        await new Promise((r) => setTimeout(r, 100));
      });
      const ids = sent.filter((a) => a.type === "threads").flatMap((a) => (a.threads ?? []).map((t) => `${t.wolf}:${t.id}`));
      assert.ok(ids.includes("alpha:alpha/feature-work-wolfpack-X"), `threads sent: ${JSON.stringify(ids)}`);
    } finally {
      proto.dispatch = real;
      hub.close();
    }
  });
});
