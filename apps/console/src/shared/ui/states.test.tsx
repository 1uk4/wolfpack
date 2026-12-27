/** Seam: src/shared/ui/states.tsx rendered to markup: roles and wording of the three states. Misses visual styling. */
import "../../testing/dom";
import React, { act } from "react";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { EmptyState, ErrorState, LoadingState } from "./states.tsx";

describe("states", () => {
  it("LoadingState renders the PageLoader with its label as the caption", () => {
    const html = renderToStaticMarkup(<LoadingState label="Loading threads" />);
    assert.match(html, /role="status"/);
    assert.match(html, /data-dw-s/);
    assert.doesNotMatch(html, /braille-spinner/);
    assert.match(html, /Loading threads/);
  });
  it("EmptyState shows a title and a hint", () => {
    const html = renderToStaticMarkup(<EmptyState title="No threads" hint="Start one from the composer." />);
    assert.match(html, /No threads/);
    assert.match(html, /Start one from the composer\./);
  });
  it("ErrorState is an alert with the message, and Retry appears only with onRetry and calls it", () => {
    assert.doesNotMatch(renderToStaticMarkup(<ErrorState message="Boom" />), /Retry/);
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    let n = 0;
    act(() => root.render(<ErrorState message="Boom" onRetry={() => n++} />));
    assert.equal(host.querySelector('[role="alert"]')!.textContent!.includes("Boom"), true);
    const retry = [...host.querySelectorAll("button")].find((b) => b.textContent === "Retry")!;
    assert.match(retry.className, /min-h-11/);
    act(() => void retry.dispatchEvent(new (globalThis as any).Event("click", { bubbles: true })));
    assert.equal(n, 1);
    act(() => root.unmount());
  });
});
