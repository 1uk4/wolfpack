import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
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

const { GraphPage } = await import("../graph-page.tsx");
const { QueryClientProvider } = await import("@tanstack/react-query");
const { createQueryClient } = await import("../../../../shared/query/query-client.ts");
const { RuntimeContext } = await import("../../../../shared/app/app.tsx");
const { EventHubProvider } = await import("../../../../shared/events/index.ts");
const { createEventHub } = await import("../../../../shared/events/hub.ts");
const { SystemsContext } = await import("../../../../shared/slots.tsx");
const { default: activity } = await import("../../../activity/index.ts");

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

/**
 * The graph page and the systems that contribute to its slots (decision 0101): Activity's toolbar button shows while Activity is on; with Activity
 * switched off the graph still draws and its own live overlay still subscribes to pack.activity.
 */
let root: Root | null = null;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = "";
});

async function mountGraph(
  hidden: string[],
  graphRead: () => Promise<typeof kb> = async () => kb,
  extra: unknown[] = [],
  packRead: () => Promise<unknown> = async () => ({ nodes: [], edges: [] }),
) {
  const opens: Array<{ activity: boolean }> = [];
  const hub = createEventHub({
    open: (a) => {
      opens.push({ activity: a.activity });
      return {
        async *[Symbol.asyncIterator]() {
          await new Promise<void>((r) => a.signal.addEventListener("abort", () => r(), { once: true }));
        },
      };
    },
  });
  const prefs = new Map<string, unknown>([["console.hidden-systems", hidden]]);
  const rt = {
    auth: {
      get: (
        (a) => () =>
          a
      )({ paired: true, repair: false }),
      subscribe: () => () => {},
    },
    hub,
    connection: { get: () => ({ status: "connected" }), subscribe: () => () => {} },
    client: {
      api: {
        kb: { graph: graphRead },
        graph: { get: packRead },
        workspaces: { branches: async () => ({ branches: [] }) },
        activity: { presence: async () => ({ v: 1, pack: "p", at: Date.now(), wolves: [], subagents: [], owner: [], threads: [] }) },
      },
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
            <SystemsContext.Provider value={[activity, ...extra] as never}>
              <GraphPage />
            </SystemsContext.Provider>
          </EventHubProvider>
        </RuntimeContext.Provider>
      </QueryClientProvider>,
    ),
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });
  return { opens, hub };
}

describe("graph page focus link", () => {
  it("#/graph?focus=<id> centres on the node and rings it once the data has loaded", async () => {
    const { GraphCanvasRenderer } = await import("./graph-canvas.ts");
    const proto = GraphCanvasRenderer.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
    const seen: Array<[string, unknown]> = [];
    const real = { focusOn: proto.focusOn!, setOverlayHighlight: proto.setOverlayHighlight! };
    // Observe the renderer's two calls and let them through.
    proto.focusOn = function (this: unknown, ids: unknown, ...rest: unknown[]) {
      seen.push(["focusOn", ids]);
      return real.focusOn.call(this, ids, ...rest);
    };
    proto.setOverlayHighlight = function (this: unknown, h: unknown) {
      seen.push(["ring", h]);
      return real.setOverlayHighlight.call(this, h);
    };
    (window as unknown as { location: { hash: string } }).location.hash = "#/graph?focus=dom:b";
    try {
      const { hub } = await mountGraph([]);
      await act(async () => {
        await new Promise((r) => setTimeout(r, 400));
      });
      assert.deepEqual(
        seen.filter(([k]) => k === "focusOn"),
        [["focusOn", ["dom:b"]]],
      );
      assert.deepEqual(
        seen.filter(([k, v]) => k === "ring" && v !== null),
        [["ring", { nodeId: "dom:b" }]],
      );
      hub.close();
    } finally {
      proto.focusOn = real.focusOn;
      proto.setOverlayHighlight = real.setOverlayHighlight;
      (window as unknown as { location: { hash: string } }).location.hash = "";
    }
  });
});

describe("graph page focusThread link", () => {
  const loc = window as unknown as { location: { hash: string } };
  async function withThreadNode(node: string | null, run: (focused: unknown[][]) => Promise<void>) {
    const { GraphCanvasRenderer } = await import("./graph-canvas.ts");
    const { LiveOverlay } = await import("./live-overlay.ts");
    const r = GraphCanvasRenderer.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
    const o = LiveOverlay.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
    const real = { focusOn: r.focusOn!, threadFocusId: o.threadFocusId! };
    const focused: unknown[][] = [];
    r.focusOn = function (this: unknown, ...a: unknown[]) {
      focused.push(a);
      return real.focusOn.call(this, ...a);
    };
    o.threadFocusId = () => node;
    loc.location.hash = "#/graph?focusThread=howler%2Ffeat-a";
    try {
      await run(focused);
    } finally {
      r.focusOn = real.focusOn;
      o.threadFocusId = real.threadFocusId;
      loc.location.hash = "";
    }
  }

  it("flies the camera to the thread's node and then clears the parameter", async () => {
    await withThreadNode("dom:b", async (focused) => {
      const { hub } = await mountGraph([]);
      await act(async () => {
        await new Promise((r) => setTimeout(r, 100));
      });
      assert.deepEqual(
        focused.map((a) => a[0]),
        [["dom:b"]],
      );
      assert.equal(loc.location.hash, "#/graph");
      hub.close();
    });
  });

  it("says the item is not on the map when the thread's node never appears, and clears the parameter", async () => {
    await withThreadNode(null, async () => {
      const { hub } = await mountGraph([]);
      // The camera tries for about four seconds; wait for the notice instead of a fixed time.
      for (let i = 0; i < 80 && !/That item isn't in the graph\./.test(document.body.textContent ?? ""); i++)
        await act(async () => {
          await new Promise((r) => setTimeout(r, 100));
        });
      assert.match(document.body.textContent ?? "", /That item isn't in the graph\./);
      assert.equal(loc.location.hash, "#/graph");
      hub.close();
    });
  });
});

describe("graph page refetch", () => {
  it("coming back to the window reads the map again, once for a burst of focus events", async () => {
    let reads = 0;
    const { hub } = await mountGraph([], async () => {
      reads++;
      return kb;
    });
    assert.equal(reads, 1);
    // A fake clock for the 500ms debounce; real timers come back before the read is awaited.
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      window.dispatchEvent(new window.Event("focus"));
      window.dispatchEvent(new window.Event("focus"));
      mock.timers.tick(499);
      assert.equal(reads, 1);
      mock.timers.tick(1);
    } finally {
      mock.timers.reset();
    }
    await act(async () => {
      await new Promise((r) => setTimeout(r, 60));
    });
    assert.equal(reads, 2);
    hub.close();
  });
});

describe("graph page hooks", () => {
  it("keeps the same hooks in the same order when the map arrives with workspaces after the loading render", async () => {
    const errors: string[] = [];
    const real = console.error;
    console.error = (...a: unknown[]) => {
      errors.push(a.map(String).join(" "));
    };
    try {
      const { hub } = await mountGraph(
        [],
        async () => kb,
        [],
        async () => ({ nodes: [{ id: "ws:alpha", kind: "workspace", label: "alpha", counts: { git: 1 } }], edges: [] }),
      );
      assert.deepEqual(
        errors.filter((e) => /order of Hooks|more hooks|fewer hooks/i.test(e)),
        [],
      );
      assert.ok(document.querySelector("canvas"), "the map is drawn");
      hub.close();
    } finally {
      console.error = real;
    }
  });
});

describe("graph page notices", () => {
  it("a focus link to a node that is not in the map says so and the address drops the parameter and keeps the graph tab", async () => {
    const loc = window as unknown as { location: { hash: string } };
    loc.location.hash = "#/graph?focus=ent:gone";
    try {
      const { hub } = await mountGraph([]);
      assert.match(document.body.textContent ?? "", /That item isn't in the graph\./);
      assert.equal(loc.location.hash, "#/graph");
      hub.close();
    } finally {
      loc.location.hash = "";
    }
  });

  it("a hub with no knowledge base online shows an empty state, not an error", async () => {
    const { V1ClientError } = await import("@wolfpack/client/browser");
    const { hub } = await mountGraph([], async () => {
      throw new V1ClientError("unavailable", "No wolf can read the knowledge base.");
    });
    const text = document.body.textContent ?? "";
    assert.match(text, /Knowledge graph unavailable/);
    assert.match(text, /No wolf can read the knowledge base\./);
    assert.doesNotMatch(text, /Couldn't load the knowledge graph/);
    hub.close();
  });
});

describe("graph page slots", () => {
  it("draws no Activity toolbar button or feed box on the Knowledge page (the panel's Activity tab replaces them)", async () => {
    const { hub } = await mountGraph([]);
    assert.ok(document.querySelector("canvas"), "the map is drawn");
    assert.equal(document.querySelector('button[aria-label="Activity"]'), null);
    hub.close();
  });

  it("with Activity switched off the graph still renders and its live overlay still receives events", async () => {
    const { opens, hub } = await mountGraph(["activity"]);
    assert.ok(document.querySelector("canvas"), "the map is drawn");
    assert.equal(document.querySelector('button[aria-label="Activity"]'), null);
    assert.equal(opens.at(-1)?.activity, true, "the overlay still asks for activity frames");
    assert.equal(hub.activeTopics().includes("pack.activity"), true);
    hub.close();
  });
});

describe("graph page focus link and the panel", () => {
  it("the docked panel starts closed until the owner opens it", async () => {
    const seen = { view: () => <p data-testid="panel-seen">open</p> };
    const knowledge = {
      id: "knowledge",
      required: true,
      slots: {},
      routes: [],
      links: {},
      nav: [{ route: "x", label: "Knowledge", group: "knowledge" }],
      panel: { id: "kb", label: "Knowledge", order: -1, ...seen },
    };
    const { hub } = await mountGraph([], async () => kb as never, [knowledge]);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 200));
    });
    assert.equal(document.body.querySelector("[data-testid=panel-seen]"), null);
    hub.close();
  });
  it("#/kb?focus=ent:x also selects the entry: the Knowledge tab receives it as its node", async () => {
    const loc = window as unknown as { location: { hash: string } };
    const seen = { view: (p: { focusNode?: string }) => <p data-testid="panel-seen">{p.focusNode ?? "none"}</p> };
    const knowledge = {
      id: "knowledge",
      required: true,
      slots: {},
      routes: [],
      links: {},
      nav: [{ route: "x", label: "Knowledge", group: "knowledge" }],
      panel: { id: "kb", label: "Knowledge", order: -1, ...seen },
    };
    const withEntry = { ...kb, nodes: [...kb.nodes, { id: "ent:x", kind: "entry", label: "x", depth: 1 }] };
    loc.location.hash = "#/kb?focus=ent:x";
    try {
      const { hub } = await mountGraph([], async () => withEntry as never, [knowledge]);
      await act(async () => {
        await new Promise((r) => setTimeout(r, 200));
      });
      assert.equal(document.body.querySelector("[data-testid=panel-seen]")?.textContent, "ent:x");
      hub.close();
    } finally {
      loc.location.hash = "";
    }
  });
});
