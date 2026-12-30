/**
 * GraphView over the real renderer on a stand-in canvas: the saved camera is restored when it arrives after the first render,
 * and a data change feeds the same renderer (bodies and camera stay) instead of building a new one.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
const ctx = new Proxy({}, { get: (_t, p) => (p === "getImageData" ? () => ({ data: [10, 20, 30, 255] }) : () => undefined), set: () => true });
/** 0 = the canvas is not laid out yet: the renderer then keeps a restored camera instead of refitting over it. */
let laidOut = 0;
const makeElement = dom.document.createElement.bind(dom.document);
// linkedom's canvas has no 2d context and no layout: give every canvas the surface the renderer reads.
dom.document.createElement = ((tag: string) => {
  const el = makeElement(tag) as unknown as Record<string, unknown>;
  if (tag.toLowerCase() === "canvas") {
    el.getContext = () => ctx;
    Object.defineProperty(el, "clientWidth", { get: () => (laidOut ? 800 : 0) });
    Object.defineProperty(el, "clientHeight", { get: () => (laidOut ? 600 : 0) });
    el.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600 });
  }
  return el;
}) as typeof dom.document.createElement;
// d3-timer picks its frame function (window.requestAnimationFrame or a setTimeout fallback) when it first loads. Load it before the stubs below:
// the never-firing rAF stub would otherwise leave its 1 s poke interval alive and the test process would never exit.
await import("d3-force");
Object.assign(globalThis, {
  window: Object.assign(dom.window, { devicePixelRatio: 1 }),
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

const { GraphView } = await import("./graph-view.tsx");
const { DEFAULT_RENDER_SETTINGS } = await import("../model/render-settings.ts");
const { EMPTY_GROUPS } = await import("../model/groups.ts");
type Props = React.ComponentProps<typeof GraphView>;

const node = (id: string) => ({ id, kind: "domain" as const, label: id, depth: 0 as const });
const graphOf = (...ids: string[]): Props["graph"] => ({
  nodes: ids.map(node),
  edges: [],
  layers: { archivedWork: false, denTopics: false },
  domain: null,
  domains: [],
  generated: "2026-01-01T00:00:00Z",
});

let root: Root | null = null;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = "";
});

const base = (over: Partial<Props>): Props => ({
  graph: graphOf("dom:a"),
  settings: DEFAULT_RENDER_SETTINGS,
  changeSettings: () => {},
  groups: EMPTY_GROUPS,
  stored: null,
  commitPositions: () => {},
  commitCamera: () => {},
  onOpen: () => {},
  ...over,
});
const mount = async (props: Props) => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(<GraphView {...props} />));
};
const update = async (props: Props) => {
  await act(async () => root!.render(<GraphView {...props} />));
};

describe("GraphView over the renderer", () => {
  it("restores the saved camera that arrives after the first render", async () => {
    laidOut = 0;
    const cameras: Array<{ k: number; x: number; y: number }> = [];
    const props = base({ graph: graphOf("dom:a", "dom:b", "dom:c", "dom:d"), commitCamera: (c) => cameras.push(c) });
    await mount(props);
    await update({ ...props, stored: { positions: {}, camera: { k: 1, x: 30, y: 40 } } });
    await act(async () => root!.unmount()); // the unmount flushes the pending camera write
    root = null;
    const last = cameras.at(-1);
    assert.deepEqual({ k: last?.k, x: last?.x, y: last?.y }, { k: 1, x: 30, y: 40 });
  });

  it("the settings panel's dependency-arrow switch reaches the renderer", async () => {
    laidOut = 1;
    const { GraphSettingsPanel } = await import("./graph-settings-panel.tsx");
    const fed: boolean[] = [];
    const spy = (r: { setSettings(s: { depArrows: boolean }): void } | null) => {
      if (!r) return;
      const real = r.setSettings.bind(r);
      r.setSettings = (s) => {
        fed.push(s.depArrows);
        real(s);
      };
    };
    function Harness() {
      const [settings, set] = React.useState(DEFAULT_RENDER_SETTINGS);
      return (
        <>
          <GraphSettingsPanel settings={settings} changeSettings={(u) => set(u)} />
          <GraphView {...base({ stored: { positions: {}, camera: null }, settings, changeSettings: (u) => set(u), onRenderer: (r) => spy(r as never) })} />
        </>
      );
    }
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root!.render(<Harness />));
    const box = document.querySelector('button[role="switch"][aria-label="Dependency arrows"]') as HTMLButtonElement;
    assert.ok(box, "the panel shows the Dependency arrows switch");
    assert.equal(DEFAULT_RENDER_SETTINGS.depArrows, false);
    await act(async () => {
      box.click();
    });
    assert.equal(fed.at(-1), true, "the renderer was handed depArrows on");
  });

  it("a data change feeds the same renderer, and the bodies stay where they were", async () => {
    laidOut = 1;
    const seen: Array<unknown> = [];
    const props = base({ stored: { positions: {}, camera: null }, onRenderer: (r) => seen.push(r) });
    await mount(props);
    const first = seen.at(-1) as { positions(): Map<string, { x: number; y: number }> };
    assert.ok(first, "a renderer is built");
    await update({ ...props, graph: graphOf("dom:a", "dom:b") });
    assert.equal(seen.length, 1, "no second renderer, no teardown");
    assert.ok(first.positions().has("dom:a"), "the existing node is still a body");
    assert.ok(first.positions().has("dom:b"), "the new node is laid out");
  });
});

const click = async (at: { x: number; y: number }) => {
  const canvas = document.querySelector("canvas")!;
  await act(async () => {
    for (const type of ["pointerdown", "pointerup"]) {
      const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
      canvas.dispatchEvent(Object.assign(event, { button: 0, pointerId: 1, pointerType: "mouse", clientX: at.x, clientY: at.y }));
    }
  });
};
const record = (renderer: any, ...methods: string[]): unknown[] => {
  const calls: unknown[] = [];
  for (const method of methods) {
    const real = renderer[method].bind(renderer);
    renderer[method] = (...args: unknown[]) => {
      calls.push([method, args[0]]);
      return real(...args);
    };
  }
  return calls;
};

describe("GraphView: the bold label", () => {
  const labelled = async () => {
    laidOut = 1;
    let renderer: any = null;
    const props = base({ docked: true, selectedId: null, stored: { positions: {}, camera: null }, onRenderer: (r) => (renderer = r ?? renderer) });
    await mount(props);
    return { props, renderer, calls: record(renderer, "setSelectedNode") };
  };

  it("stays while the page has no selection, and clears when a selection goes away", async () => {
    const { props, renderer, calls } = await labelled();
    renderer.setSelectedNode("dom:a");
    await update({ ...props });
    await update({ ...props, selectedId: "dom:a" });
    assert.deepEqual(calls, [["setSelectedNode", "dom:a"]]);
    await update({ ...props, selectedId: null });
    assert.deepEqual(calls.at(-1), ["setSelectedNode", null]);
  });

  it("clears on a background click", async () => {
    const { calls } = await labelled();
    await click({ x: 1, y: 1 });
    assert.deepEqual(calls, [["setSelectedNode", null]]);
  });
});

describe("GraphView: a click on a work node", () => {
  it("reports the node to the page and leaves the map as it was", async () => {
    laidOut = 1;
    const graph = graphOf("dom:d");
    graph.nodes.push(
      { id: "fac:d", kind: "factory", label: "d", depth: 1, domain: "d" },
      { id: "work:a", kind: "work", label: "a", depth: 3, domain: "d", stage: "plan", workKind: "task" },
      { id: "work:b", kind: "work", label: "b", depth: 3, domain: "d", stage: "plan", workKind: "task" },
    );
    graph.edges.push(
      { source: "dom:d", target: "fac:d", kind: "hierarchy" },
      { source: "fac:d", target: "work:a", kind: "hierarchy" },
      { source: "fac:d", target: "work:b", kind: "hierarchy" },
      { source: "work:a", target: "work:b", kind: "dependsOn" },
    );
    let renderer: any = null;
    const picked: Array<string | null> = [];
    await mount(
      base({ graph, docked: true, stored: { positions: {}, camera: null }, onSelect: (id) => picked.push(id), onRenderer: (r) => (renderer = r ?? renderer) }),
    );
    const before = { positions: [...renderer.positions()], at: renderer.nodeScreenPos("work:a") };
    const touched = record(renderer, "setSelectedNode", "setHighlight", "setOverlayHighlight", "focusOn");
    await click(before.at);
    assert.deepEqual(picked, ["work:a"]);
    assert.deepEqual(touched, [], "no label, dimming, ring or camera move");
    assert.equal(renderer.simState.active, false, "no reheat");
    assert.deepEqual({ positions: [...renderer.positions()], at: renderer.nodeScreenPos("work:a") }, before);
  });
});
