/** Seam: systems/thread StallNotice: shows after 10 s without content changes, names an open tool, and resets only on a content change. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true });

const { StallNotice } = await import("./stall-notice.tsx");

let root: Root | null = null;
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.innerHTML = "";
  mock.timers.reset();
});

const snap = (parts: unknown[], connection = "live") => ({
  status: "streaming",
  error: null,
  connection,
  cards: [],
  messages: [{ id: "m", role: "assistant", parts }],
});
const text = { type: "text", text: "hi" };
const bash = { type: "tool-bash", toolName: "bash", toolCallId: "c1", state: "input-available" };

describe("stall-notice", () => {
  it("shows on a page opened mid-turn: thread busy, snapshot status ready, tool part open", async () => {
    mock.timers.enable({ apis: ["setInterval", "Date"], now: 2_000_000 });
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const s = { ...snap([{ type: "tool-bash", toolCallId: "c9", state: "input-streaming" }]), status: "ready" };
    await act(async () => {
      root!.render(<StallNotice ctx={{ snapshot: s } as never} working />);
    });
    await act(async () => {
      mock.timers.tick(16_000);
    });
    assert.equal(host.querySelector('[data-testid="stall-notice"]')?.textContent, "bash running 16 s");
  });

  it("appears after 10 s of no change, names the open tool, and resets on a content change", async () => {
    mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000_000 });
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const show = (s: unknown) =>
      act(async () => {
        root!.render(<StallNotice ctx={{ snapshot: s } as never} working />);
      });
    const notice = () => host.querySelector('[data-testid="stall-notice"]');
    await show(snap([text]));
    await act(async () => {
      mock.timers.tick(5_000);
    });
    assert.equal(notice(), null);
    await act(async () => {
      mock.timers.tick(6_000);
    });
    assert.equal(notice()?.textContent, "No updates for 11 s");
    await show(snap([text, bash]));
    assert.equal(notice(), null);
    await act(async () => {
      mock.timers.tick(12_000);
    });
    assert.match(notice()?.textContent ?? "", /^bash running 12 s$/);
    await show(snap([text, bash]));
    assert.match(notice()?.textContent ?? "", /^bash running/);
  });

  it("counts tool input growth as activity", async () => {
    mock.timers.enable({ apis: ["setInterval", "Date"], now: 3_000_000 });
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const show = (s: unknown) =>
      act(async () => {
        root!.render(<StallNotice ctx={{ snapshot: s } as never} working />);
      });
    await show(snap([{ ...bash, input: { cmd: "a" } }]));
    await act(async () => {
      mock.timers.tick(9_000);
    });
    await show(snap([{ ...bash, input: { cmd: "abcdef" } }]));
    await act(async () => {
      mock.timers.tick(5_000);
    });
    assert.equal(host.querySelector('[data-testid="stall-notice"]'), null);
  });

  it("ignores an open tool part in an older message", async () => {
    mock.timers.enable({ apis: ["setInterval", "Date"], now: 4_000_000 });
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const s = {
      ...snap([text]),
      messages: [
        { id: "o", role: "assistant", parts: [bash] },
        { id: "m", role: "assistant", parts: [text] },
      ],
    };
    await act(async () => {
      root!.render(<StallNotice ctx={{ snapshot: s } as never} working />);
    });
    await act(async () => {
      mock.timers.tick(12_000);
    });
    assert.equal(host.querySelector('[data-testid="stall-notice"]')?.textContent, "No updates for 12 s");
  });

  it("shows the link notice after the grace period and clears when the link is back", async () => {
    mock.timers.enable({ apis: ["setInterval", "Date"], now: 5_000_000 });
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const show = (s: unknown) =>
      act(async () => {
        root!.render(<StallNotice ctx={{ snapshot: s } as never} working />);
      });
    const notice = () => host.querySelector('[data-testid="stall-notice"]');
    await show(snap([text], "reconnecting"));
    await act(async () => {
      mock.timers.tick(2_000);
    });
    assert.equal(notice(), null);
    await act(async () => {
      mock.timers.tick(2_000);
    });
    assert.equal(notice()?.textContent, "Connection to the wolf lost. Reconnecting…");
    await show(snap([text], "live"));
    assert.equal(notice(), null);
  });
});
