/** The Activity page's loading more: a stale answer never lands under new filters, a failed more keeps the rows and retries the same cursor, 403/404 end the list. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
const win = dom.window as unknown as Record<string, unknown>;
win.location = { hash: "" };
Object.assign(globalThis, {
  window: dom.window,
  document: dom.document,
  Element: dom.window.Element,
  HTMLElement: dom.window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
});

const { ActivityPage } = await import("./activity-page.tsx");
const { QueryClientProvider } = await import("@tanstack/react-query");
const { createQueryClient } = await import("../../../shared/query/query-client.ts");
const { RuntimeContext } = await import("../../../shared/app/app.tsx");

/** The test DOM has no IntersectionObserver: a stand-in whose live observers fire when the test scrolls the sentinel into view. */
const observers = new Set<(entries: { isIntersecting: boolean }[]) => void>();
(globalThis as Record<string, unknown>).IntersectionObserver = class {
  cb: (entries: { isIntersecting: boolean }[]) => void;
  constructor(cb: (entries: { isIntersecting: boolean }[]) => void) {
    this.cb = cb;
  }
  observe() {
    observers.add(this.cb);
  }
  disconnect() {
    observers.delete(this.cb);
  }
};
const scrollToEnd = async () => {
  await act(async () => {
    for (const cb of [...observers]) cb([{ isIntersecting: true }]);
    await new Promise((r) => setTimeout(r, 10));
  });
};

let root: Root | null = null;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = "";
  (win.location as { hash: string }).hash = "";
});

const row = (id: string, wolf = "howler") => ({ id, source: "activity", ts: Date.now() - 5000, verb: "shipped", actor: { kind: "wolf", wolf } });
/** A full visible page: 20 rows of distinct actors, so nothing merges and the page never auto-loads on. */
const fullPage = () => Array.from({ length: 20 }, (_, i) => row(`p${i}`, `wolf${i}`));
type Q = Record<string, string>;
const httpError = (status: number) => Object.assign(new Error(`http ${status}`), { status });
const tick = () => new Promise((r) => setTimeout(r, 10));

async function mount(history: (a: { query: Q }) => Promise<unknown>) {
  const rt = {
    auth: {
      get: (
        (a) => () =>
          a
      )({ paired: true, repair: false }),
      subscribe: () => () => {},
    },
    client: { api: { activity: { history } } },
  };
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root!.render(
      <QueryClientProvider client={createQueryClient({ queries: { retry: false, gcTime: 0 } })}>
        <RuntimeContext.Provider value={rt as never}>
          <ActivityPage />
        </RuntimeContext.Provider>
      </QueryClientProvider>,
    ),
  );
  await act(async () => {
    await tick();
  });
}
const count = () => document.querySelectorAll("[data-testid=activity-row]").length;
const click = async (sel: string) => {
  await act(async () => {
    (document.querySelector(sel) as HTMLElement).click();
    await tick();
  });
};

describe("activity page load more", () => {
  it("a later page answer that arrives after the filters changed is dropped", async () => {
    let release: (v: unknown) => void = () => {};
    const history = async ({ query }: { query: Q }) => {
      if (query.cursor)
        return new Promise((r) => {
          release = r;
        });
      return query.verb === "kb-read" ? { items: [row("new1")], next: null } : { items: [row("a1")], next: "c2" };
    };
    await mount(history);
    await scrollToEnd();
    (win.location as { hash: string }).hash = "#/activity?verb=kb-read";
    await act(async () => {
      (dom.window as unknown as EventTarget).dispatchEvent(new dom.window.Event("hashchange"));
      await tick();
    });
    await act(async () => {
      release({ items: [row("old2")], next: null });
      await tick();
    });
    assert.equal(count(), 1);
  });

  it("a failed loading more keeps the rows, offers its own retry on the same cursor, and 404 ends the list quietly", async () => {
    const cursors: (string | undefined)[] = [];
    let fail: number | null = 500;
    const history = async ({ query }: { query: Q }) => {
      cursors.push(query.cursor);
      if (!query.cursor) return { items: fullPage(), next: "c2" };
      if (fail === 500) throw httpError(500);
      if (fail === 404) throw httpError(404);
      return { items: [row("a2")], next: null };
    };
    await mount(history);
    await scrollToEnd();
    assert.equal(count(), 20);
    assert.match(document.body.textContent ?? "", /Could not load more/);
    await click("[data-testid=activity-more-retry]");
    assert.deepEqual(cursors, [undefined, "c2", "c2"]);
    fail = 404;
    await click("[data-testid=activity-more-retry]");
    assert.equal(count(), 20);
    assert.equal(document.querySelector("[data-testid=activity-more-retry]"), null);
    assert.equal(document.querySelector("[data-testid=activity-sentinel]"), null);
    assert.equal(document.querySelector("[role=alert]"), null);
  });
  it("a first page that fails (404) shows the error with a Retry, not the empty state", async () => {
    let calls = 0;
    await mount(async () => {
      calls += 1;
      if (calls === 1) throw httpError(404);
      return { items: [row("a1")], next: null };
    });
    assert.equal(document.querySelector("[role=alert]")?.textContent?.includes("Could not load activity"), true);
    assert.doesNotMatch(document.body.textContent ?? "", /No activity yet/);
    await click("[role=alert] button");
    assert.equal(count(), 1);
  });
});
