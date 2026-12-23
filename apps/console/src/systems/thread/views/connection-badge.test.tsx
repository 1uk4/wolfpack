/** Seam: ConnectionBadge renders icon only; the state is in aria-label and title. */
import { dom } from "../../../testing/dom.ts";
import React, { act } from "react";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createRoot } from "react-dom/client";

const { ConnectionBadge } = await import("./connection-badge.tsx");

it("shows no visible text and names each state in aria-label and title", async () => {
  const host = dom.document.createElement("div");
  dom.document.body.appendChild(host);
  const root = createRoot(host);
  for (const [state, label] of [
    ["live", "Live"],
    ["reconnecting", "Reconnecting"],
    ["offline", "Not connected"],
  ] as const) {
    await act(async () => root.render(<ConnectionBadge state={state} />));
    const el = host.querySelector('[role="status"]')!;
    assert.equal(el.getAttribute("aria-label"), label);
    assert.equal(el.getAttribute("title"), label);
    assert.equal(el.textContent, "");
  }
  await act(async () => root.unmount());
});
