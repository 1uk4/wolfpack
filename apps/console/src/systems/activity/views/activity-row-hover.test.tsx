/** A history row under the pointer or focus names its wolf and target in the shared KB hover store; leaving clears it. */
import { dom } from "../../../testing/dom.ts";
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";

const { ActivityHistoryView } = await import("./activity-history-view.tsx");
const { getKbHover } = await import("../../../shared/kb-hover.ts");

let root: Root | null = null;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = "";
});

describe("activity row hover", () => {
  it("sets the KB hover focus on enter and clears it on leave", async () => {
    const rows = [{ id: "r1", ts: Date.now(), verb: "wrote", actor: { kind: "wolf", wolf: "alpha" }, target: { kind: "entry", id: "e1" } }];
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () =>
      root!.render(<ActivityHistoryView status="ready" rows={rows as never} onMore={() => {}} onRetry={() => {}} graphHref={(n) => `#${n}`} />),
    );
    const li = document.querySelector('[data-testid="activity-row"]')!;
    const ev = (type: string, related: unknown) => {
      const e = new dom.window.Event(type, { bubbles: true }) as unknown as Record<string, unknown>;
      e.relatedTarget = related;
      return e as unknown as Event;
    };
    await act(async () => {
      li.dispatchEvent(ev("mouseover", null));
    });
    assert.deepEqual(getKbHover(), { wolf: "alpha", target: { kind: "entry", id: "e1" } });
    await act(async () => {
      li.dispatchEvent(ev("mouseout", document.body));
    });
    assert.equal(getKbHover(), null);
  });
});
