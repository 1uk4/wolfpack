/** Seam: src/systems/thread/views/cards (MermaidError, MermaidBlock, MermaidOverlay): the diagram's failure card, inline block and full-screen overlay. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
  window: dom.window,
  document: dom.document,
  IS_REACT_ACT_ENVIRONMENT: true,
  getComputedStyle: () => ({ getPropertyValue: () => "" }),
});
for (const k of ["KeyboardEvent", "Event", "HTMLElement", "Node"] as const)
  (globalThis as Record<string, unknown>)[k] = (dom.window as unknown as Record<string, unknown>)[k];

const { createRoot } = await import("react-dom/client");
const { MermaidError } = await import("./mermaid-error.tsx");
const { MermaidBlock } = await import("./mermaid-block.tsx");
const { MermaidOverlay } = await import("./mermaid-overlay.tsx");
const { DiagramProvider, useOpenDiagramState } = await import("./diagram-context.tsx");
const { setMermaidLoader } = await import("./mermaid-render.ts");

let root: Root | null = null;
let renders: string[] = [];
let pending: Record<string, (svg: string) => void> = {};
let failWith: string | null = null;
beforeEach(() => {
  renders = [];
  pending = {};
  failWith = null;
  setMermaidLoader(async () => ({
    initialize: () => undefined,
    render: (_id: string, source: string) => {
      renders.push(source);
      if (failWith) return Promise.reject(new Error(failWith));
      if (source.startsWith("slow"))
        return new Promise<{ svg: string }>((res) => {
          pending[source] = (svg) => res({ svg });
        });
      return Promise.resolve({ svg: `<svg viewBox="0 0 100 50" data-src="${source}"></svg>` });
    },
  }));
});
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.innerHTML = "";
});

const mount = async (node: React.ReactNode): Promise<HTMLElement> => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(node);
  });
  return host;
};
const rerender = async (node: React.ReactNode): Promise<void> =>
  void (await act(async () => {
    root!.render(node);
  }));
const esc = (): Event => Object.assign(new Event("keydown", { bubbles: true }), { key: "Escape" });
const flush = async (): Promise<void> =>
  void (await act(async () => {
    await Promise.resolve();
  }));

describe("MermaidError", () => {
  it("shows the heading, the message and a closed source block, and Retry calls back once", async () => {
    let calls = 0;
    const host = await mount(<MermaidError source="graph TD" error="bad syntax" retry={() => calls++} />);
    assert.match(host.textContent!, /Diagram failed to render/);
    assert.match(host.textContent!, /bad syntax/);
    assert.match(host.textContent!, /Show diagram source/);
    assert.equal(host.querySelector("details")!.hasAttribute("open"), false);
    const retry = Array.from(host.querySelectorAll("button")).find((b) => b.textContent === "Retry")!;
    await act(async () => {
      retry.dispatchEvent(new Event("click", { bubbles: true }));
    });
    assert.equal(calls, 1);
  });
});

describe("MermaidBlock", () => {
  it("shows a busy spinner and never renders while the fence is streaming", async () => {
    const host = await mount(<MermaidBlock source="graph TD" streaming />);
    assert.equal(host.querySelector('[data-testid="mermaid-pending"]')!.getAttribute("aria-busy"), "true");
    assert.deepEqual(renders, []);
  });
  it("never shows the old result after the source changes", async () => {
    const host = await mount(<MermaidBlock source="first" />);
    assert.ok(host.querySelector('[data-src="first"]'));
    await rerender(<MermaidBlock source="slow second" />);
    assert.equal(host.querySelector('[data-src="first"]'), null);
    assert.ok(host.querySelector('[data-testid="mermaid-pending"]'));
    await act(async () => {
      pending["slow second"]!('<svg viewBox="0 0 10 10" data-src="second"></svg>');
      await Promise.resolve();
    });
    assert.ok(host.querySelector('[data-src="second"]'));
  });
  it("offers Expand only inside a page that provides the context, and opens with the source", async () => {
    const bare = await mount(<MermaidBlock source="graph TD" />);
    assert.equal(bare.querySelector('[aria-label="Expand diagram"]'), null);
    act(() => root!.unmount());
    const Probe = (): React.ReactNode => <i data-testid="probe">{useOpenDiagramState().source ?? "none"}</i>;
    const host = await mount(
      <DiagramProvider>
        <MermaidBlock source="graph TD" />
        <Probe />
      </DiagramProvider>,
    );
    const expand = host.querySelector('[aria-label="Expand diagram"]')!;
    assert.equal(expand.getAttribute("title"), "Open full-screen");
    await act(async () => {
      expand.dispatchEvent(new Event("click", { bubbles: true }));
    });
    assert.equal(host.querySelector('[data-testid="probe"]')!.textContent, "graph TD");
  });
});

describe("MermaidOverlay", () => {
  it("is a labelled dialog with its header, shows Rendering diagram… while drawing, and closes on one Esc", async () => {
    let closed = 0;
    const host = await mount(<MermaidOverlay source="slow one" onClose={() => closed++} />);
    const dialog = host.querySelector('[role="dialog"]')!;
    assert.equal(dialog.getAttribute("aria-label"), "Diagram focus");
    assert.match(dialog.textContent!, /Diagram/);
    assert.match(dialog.textContent!, /from this session/);
    assert.match(dialog.textContent!, /Rendering diagram…/);
    assert.match(dialog.textContent!, /Drag to pan · scroll to zoom/);
    await act(async () => {
      document.dispatchEvent(esc());
    });
    assert.equal(closed, 1);
    act(() => root!.unmount());
    root = null;
    await act(async () => {
      document.dispatchEvent(esc());
    });
    assert.equal(closed, 1);
  });
  it("shows the error card with Retry when the diagram fails", async () => {
    failWith = "Parse error";
    const host = await mount(<MermaidOverlay source="bad" onClose={() => undefined} />);
    await flush();
    assert.match(host.textContent!, /Diagram failed to render/);
    assert.match(host.textContent!, /Retry/);
  });
});
