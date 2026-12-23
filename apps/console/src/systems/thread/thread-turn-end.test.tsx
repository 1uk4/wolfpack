/** Seam: useThreadTurnEnd (work-wolfpack-gPSDbx4). Switching threads while the old one was working must not read the new thread's git or cost as if its turn ended; a real turn end still does. In a DOM with a real QueryClient. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true });

const { useThreadTurnEnd } = await import("./hooks.ts");

function Probe({ id, working }: { id: string; working: boolean }) {
  useThreadTurnEnd(id, working);
  return null;
}

let root: Root | null = null;
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
});

/** Literal keys, as the cost and git queries use them; a seeded query reads as invalidated once the hook invalidates it. */
function setup() {
  const client = new QueryClient();
  for (const id of ["w/a", "w/b"]) for (const part of ["git", "cost"]) client.setQueryData(["thread", id, part], {});
  root = createRoot(document.createElement("div"));
  const show = (id: string, working: boolean) =>
    act(() => {
      root!.render(
        <QueryClientProvider client={client}>
          <Probe id={id} working={working} />
        </QueryClientProvider>,
      );
    });
  const invalidated = () =>
    ["w/a", "w/b"].flatMap((id) => ["git", "cost"].filter((part) => client.getQueryState(["thread", id, part])?.isInvalidated).map((part) => `${id}:${part}`));
  return { invalidated, show };
}

describe("useThreadTurnEnd", () => {
  it("reads git and cost when the thread's own turn ends", () => {
    const { invalidated, show } = setup();
    show("w/a", true);
    show("w/a", false);
    assert.deepEqual(invalidated(), ["w/a:git", "w/a:cost"]);
  });

  it("does not treat a switch from a working thread to an idle one as a turn end", () => {
    const { invalidated, show } = setup();
    show("w/a", true);
    show("w/b", false);
    assert.deepEqual(invalidated(), []);
  });
});
