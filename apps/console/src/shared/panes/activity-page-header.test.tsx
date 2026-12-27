/** The Activity page puts its row count in the pane header status slot (work-wolfpack-WV00jbS). */
import { dom, setWide } from "../../testing/dom.ts";
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";

// A path other than /activity: the shell redirects #/activity into the Knowledge panel (nav regroup), which this pane test does not mount.
const loc = { hash: "#/feed" };
const hist = { state: null as unknown, pushState() {}, replaceState() {} };
const mem = new Map<string, string>();
Object.assign(dom.window, {
  localStorage: {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
  },
  location: loc,
  history: hist,
});

const { PaneHost } = await import("./pane-host.tsx");
const { PaneProvider } = await import("./pane-context.tsx");
const { ActivityPage } = await import("../../systems/activity/views/activity-page.tsx");
const { RuntimeContext } = await import("../app/app.tsx");
const { QueryClientProvider } = await import("@tanstack/react-query");
const { createQueryClient } = await import("../query/query-client.ts");

type Systems = Parameters<typeof PaneHost>[0]["systems"];
const systems = [{ id: "activity", nav: [], routes: [{ id: "activity", path: "/feed", title: "Activity", view: ActivityPage }] }] as unknown as Systems;

let root: Root | null = null;
const qc = createQueryClient();
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  qc.clear();
  document.body.innerHTML = "";
});

describe("activity page header", () => {
  it("shows the loaded row count in the pane header status", async () => {
    setWide(true);
    const rows = [1, 2, 3].map((n) => ({
      id: `r${n}`,
      ts: Date.now() - n * 1000,
      verb: "wrote",
      actor: { kind: "wolf", wolf: "alpha" },
      target: { kind: "entry", id: `e${n}` },
    }));
    const rt = {
      auth: {
        get: (
          (a) => () =>
            a
        )({ paired: true, repair: false }),
        subscribe: () => () => {},
      },
      client: { api: { activity: { history: async () => ({ items: rows, next: null }) } } },
    };
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () =>
      root!.render(
        <RuntimeContext.Provider value={rt as never}>
          <QueryClientProvider client={qc}>
            <PaneProvider systems={systems}>
              <PaneHost systems={systems} />
            </PaneProvider>
          </QueryClientProvider>
        </RuntimeContext.Provider>,
      ),
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.equal(document.querySelector('[data-slot="status"]')?.textContent, "3 rows");
    // The pane header carries the title: the page does not draw a second "Activity" heading.
    assert.equal(document.querySelectorAll("h1").length, 1);
  });
  it("docked in the Knowledge panel it sets no page header", async () => {
    setWide(true);
    const rows = [1, 2].map((n) => ({
      id: `r${n}`,
      ts: Date.now() - n * 1000,
      verb: "wrote",
      actor: { kind: "wolf", wolf: "alpha" },
      target: { kind: "entry", id: `e${n}` },
    }));
    const rt = {
      auth: {
        get: (
          (a) => () =>
            a
        )({ paired: true, repair: false }),
        subscribe: () => () => {},
      },
      client: { api: { activity: { history: async () => ({ items: rows, next: 5 }) } } },
    };
    const docked = [
      { id: "activity", nav: [], routes: [{ id: "activity", path: "/feed", title: "Activity", view: () => <ActivityPage onFocusNode={() => {}} /> }] },
    ] as unknown as Systems;
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () =>
      root!.render(
        <RuntimeContext.Provider value={rt as never}>
          <QueryClientProvider client={qc}>
            <PaneProvider systems={docked}>
              <PaneHost systems={docked} />
            </PaneProvider>
          </QueryClientProvider>
        </RuntimeContext.Provider>,
      ),
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.equal(document.querySelector('[data-slot="status"]'), null);
  });
});
