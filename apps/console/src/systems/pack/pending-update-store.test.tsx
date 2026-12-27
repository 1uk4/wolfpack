/** Seam: the pending-update store. Re-recording the same base must not publish, so an effect that records it each run cannot re-render forever (React #185). */
import { dom } from "../../testing/dom.ts";
import React, { act } from "react";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createRoot } from "react-dom/client";

const { markPendingUpdate, setPendingBase, clearAllPendingUpdates, usePendingUpdates } = await import("./pending-update.ts");

it("does not re-render when the same base is recorded again", async () => {
  let renders = 0;
  function Probe() {
    renders++;
    usePendingUpdates();
    return null;
  }
  const host = dom.document.createElement("div");
  dom.document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => root.render(<Probe />));
  await act(async () => markPendingUpdate("m1"));
  await act(async () => setPendingBase("m1", { versions: "a=1", failed: ["x"] }));
  const before = renders;
  await act(async () => setPendingBase("m1", { versions: "a=1", failed: ["x"] }));
  assert.equal(renders, before);
  clearAllPendingUpdates();
  await act(async () => root.unmount());
});
