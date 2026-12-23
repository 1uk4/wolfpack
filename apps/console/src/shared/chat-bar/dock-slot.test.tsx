/** Seam: shared/chat-bar/dock-slot: a page leaving takes back only a slot that is still its own. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true });
const { clearDockSlot, setDockSlot, useDockSlot } = await import("./dock-slot.ts");

it("a hidden page clearing its old slot leaves the one the shown page just set", async () => {
  const seen: (string | null)[] = [];
  const Probe = () => {
    seen.push(useDockSlot("p")?.id ?? null);
    return null;
  };
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe />));
  const mine = document.createElement("div");
  mine.id = "mine";
  const shown = document.createElement("div");
  shown.id = "shown";
  await act(async () => setDockSlot("p", mine));
  await act(async () => setDockSlot("p", shown));
  await act(async () => clearDockSlot("p", mine));
  assert.equal(seen.at(-1), "shown");
  await act(async () => clearDockSlot("p", shown));
  assert.equal(seen.at(-1), null);
  await act(async () => root.unmount());
});
