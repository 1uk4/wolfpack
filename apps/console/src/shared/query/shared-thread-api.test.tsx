/** Seam: the thread api the page (useThreadApi) and the floating bar (useFrameThreadApi) get. One session exists per (api, thread), so they must be the SAME object or a sent message lands in a session the page never reads. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true });

const { createRoot } = await import("react-dom/client");
const { QueryClientProvider } = await import("@tanstack/react-query");
const { createQueryClient } = await import("./query-client.ts");
const { RuntimeContext } = await import("../app/app.tsx");
const { useThreadApi } = await import("../../systems/thread/hooks.ts");
const { useFrameThreadApi } = await import("../shell/frame-data.ts");
const { sessionEntry } = await import("../../systems/thread/model/session-registry.ts");

let root: Root | null = null;
const qc = createQueryClient();
afterEach(async () => {
  qc.clear();
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = "";
});

it("the page and the floating bar share one thread session, so a sent message shows in the page", async () => {
  const rt = { client: { api: {}, prefs: { read: async () => ({ value: "sdk" }) } } } as never;
  let page: unknown = null;
  let bar: unknown = null;
  const Page = () => {
    page = useThreadApi();
    return null;
  };
  const Bar = () => {
    bar = useFrameThreadApi();
    return null;
  };
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <RuntimeContext.Provider value={rt}>
        <QueryClientProvider client={qc}>
          <Page />
          <Bar />
        </QueryClientProvider>
      </RuntimeContext.Provider>,
    ),
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  assert.equal(page !== null && bar !== null, true, "both apis resolved");
  assert.equal(sessionEntry(page as never, "howler/t1") === sessionEntry(bar as never, "howler/t1"), true);
});
