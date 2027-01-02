import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
class FakeResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
Object.assign(globalThis, {
  window: dom.window,
  document: dom.document,
  IS_REACT_ACT_ENVIRONMENT: true,
  ResizeObserver: FakeResizeObserver,
  getComputedStyle: () => ({ getPropertyValue: () => "" }),
  requestAnimationFrame: (cb: () => void) => setTimeout(cb, 16),
  cancelAnimationFrame: clearTimeout,
});
(dom.window as unknown as Record<string, unknown>).matchMedia = () => ({ matches: false });

const { createRoot } = await import("react-dom/client");
const { emptyThreadView, reduceThread } = await import("../model/index.ts");
const { projectMessages } = await import("../model/project.ts");
const { Transcript } = await import("./transcript.tsx");

const until = async (ok: () => boolean) => {
  for (let i = 0; i < 600 && !ok(); i++) await act(() => new Promise((r) => setTimeout(r, 5)));
  assert.equal(ok(), true, "condition not reached");
};

describe("transcript: a handoff page", () => {
  it("leaves out the marker lines, also a half-written one, and nothing else", async () => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    const id = "a69c2b34-1111-4222-8333-444455556666";
    for (const end of ["=== END PAGE a69c2b34-11", `=== END PAGE ${id} ===`]) {
      const text = `Here it is.\n\n=== PAGE ${id} ===\n## Next\n- ferry\n${end}`;
      const messages = [{ id: "m", role: "assistant" as const, parts: [{ type: "text", text }] }];
      await act(async () =>
        root.render(
          <Transcript messages={messages} hasMore={false} loadingEarlier={false} earlierCount={0} loadEarlier={async () => 0} renderTool={() => null} />,
        ),
      );
      await until(() => host.querySelector("li") !== null);
      assert.equal(host.querySelector("li")!.textContent!.trim(), "ferry");
      assert.match(host.textContent!, /Here it is\.\s*Next/);
      assert.doesNotMatch(host.textContent!, /===|PAGE/);
    }
    act(() => root.unmount());
    host.remove();
  });
});

describe("transcript: streamed code", () => {
  for (const [name, body, end] of [
    ["the reply is stopped", "const a = 1;\nconst b = 2;", { type: "turn-end", turnId: "t", reason: "stopped" }],
    ["a tool call follows the text", "const c = 3;\nconst d = 4;", { type: "tool-start", turnId: "t", callId: "1", name: "bash", args: {}, textOffset: 31 }],
  ] as const) {
    it(`colours a block that is still open, and keeps it once ${name}`, async () => {
      const host = document.body.appendChild(document.createElement("div"));
      const root = createRoot(host);
      const base = { threadId: "w/t", at: "2026-12-30T10:00:00.000Z", actor: { kind: "system" as const, id: "s" } };
      let view = emptyThreadView;
      const show = async (event: Record<string, unknown>) => {
        view = reduceThread(view, { ...base, ...event } as Parameters<typeof reduceThread>[1]);
        await act(async () => {
          root.render(
            <Transcript
              messages={projectMessages(view)}
              hasMore={false}
              loadingEarlier={false}
              earlierCount={0}
              loadEarlier={async () => 0}
              renderTool={() => null}
            />,
          );
        });
      };
      const coloured = () =>
        [...host.querySelectorAll('[data-streamdown="code-block-body"] code > span')].filter(
          (line) => new Set([...line.querySelectorAll("span")].map((s) => s.getAttribute("style"))).size > 1,
        ).length;

      await show({ id: 1, type: "turn-start", turnId: "t" });
      await show({ id: 2, type: "text-delta", turnId: "t", text: "```ts\n" + body });
      await until(() => coloured() === 2);
      await show({ id: 3, ...end });
      await until(() => coloured() === 2);
      act(() => root.unmount());
      host.remove();
    });
  }
});
