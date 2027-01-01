/** Seam: src/systems/thread/views (Transcript, SentAttachments): image attachments and row redraws in a DOM against a fake session and a fake upload. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { Root } from "react-dom/client";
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
});
(dom.document as unknown as Record<string, unknown>).oninput = null;
(dom.window as unknown as Record<string, unknown>).matchMedia = () => ({ matches: false });
for (const k of ["KeyboardEvent", "Event", "HTMLElement", "Node"] as const)
  (globalThis as Record<string, unknown>)[k] = (dom.window as unknown as Record<string, unknown>)[k];
// The blob URL calls are the browser boundary: a recorder stands in.
const made: string[] = [];
const revoked: string[] = [];
Object.assign(URL, {
  createObjectURL: () => {
    const u = `blob:t${made.length}`;
    made.push(u);
    return u;
  },
  revokeObjectURL: (u: string) => void revoked.push(u),
});

const { createRoot } = await import("react-dom/client");
const { createAttachments } = await import("../model/attachments.ts");
const { Transcript } = await import("./transcript.tsx");

const tick = () => new Promise((r) => setTimeout(r, 15));
let root: Root | null = null;
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.innerHTML = "";
  made.length = 0;
  revoked.length = 0;
});

describe("Transcript attachments", () => {
  it("draws a thumbnail for a user message whose image this page uploaded, a file chip otherwise", async () => {
    // An upload through the attachments model is what registers the local bytes the thumbnail draws from.
    const chips = createAttachments(async (f) => ({ id: `id-${f.name}`, name: f.name, mimeType: f.type, size: f.size }));
    chips.add([{ name: "a.png", type: "image/png", size: 10 } as File]);
    await act(async () => {
      await tick();
    });
    const messages = [
      {
        id: "m1",
        role: "user" as const,
        parts: [
          {
            type: "data-attachments",
            id: "m1-a",
            data: [
              { id: "id-a.png", name: "a.png", mimeType: "image/png", size: 10 },
              { id: "old", name: "old.png", mimeType: "image/png", size: 10 },
            ],
          },
        ],
      },
    ];
    const host = document.createElement("div");
    document.body.appendChild(host);
    const r = createRoot(host);
    await act(async () => {
      r.render(<Transcript messages={messages} hasMore={false} loadingEarlier={false} earlierCount={0} loadEarlier={async () => 0} renderTool={() => null} />);
      await tick();
    });
    const shown = Array.from(host.querySelectorAll("[data-testid='message-attachment']")) as HTMLElement[];
    assert.deepEqual(
      shown.map((s) => [s.dataset.kind, s.tagName === "IMG" ? s.getAttribute("alt") : s.textContent]),
      [
        ["thumb", "a.png"],
        ["chip", "old.png"],
      ],
    );
    await act(async () => {
      r.unmount();
      await tick();
    });
  });
});

describe("SentAttachments lazy bytes", () => {
  const att = (id: string, mimeType = "image/png") => ({ id, name: `${id}.png`, mimeType, size: 10 });
  async function render(items: Array<{ id: string; name: string; mimeType: string; size: number }>, read: (id: string) => Promise<Blob>) {
    const { SentAttachments } = await import("./attachment-chips.tsx");
    const host = document.createElement("div");
    document.body.appendChild(host);
    const r = createRoot(host);
    const draw = () => r.render(<SentAttachments items={items} read={read} />);
    await act(async () => {
      draw();
      await tick();
    });
    return {
      host,
      r,
      redraw: async () => {
        await act(async () => {
          draw();
          await tick();
        });
      },
    };
  }
  const kinds = (host: HTMLElement) => (Array.from(host.querySelectorAll("[data-testid='message-attachment']")) as HTMLElement[]).map((s) => s.dataset.kind);

  it("shows the chip, then a thumbnail once the bytes are read, and revokes the URL on unmount", async () => {
    let release!: (b: Blob) => void;
    const pending = new Promise<Blob>((res) => {
      release = res;
    });
    const t = await render([att("lazy-1")], () => pending);
    assert.deepEqual(kinds(t.host), ["chip"]);
    await act(async () => {
      release(new Blob(["x"], { type: "image/png" }));
      await tick();
    });
    assert.deepEqual(kinds(t.host), ["thumb"]);
    await act(async () => {
      t.r.unmount();
      await tick();
    });
    assert.equal(made.length, 1);
    assert.deepEqual(revoked, made);
  });

  it("keeps the file chip when the read returns an error body instead of image bytes (a JSON or HTML answer), and reads it again later", async () => {
    const reads: string[] = [];
    const bodies = [new Blob(['{"code":"not_found"}'], { type: "application/json" }), new Blob(["<!doctype html>"], { type: "text/html" })];
    const t = await render([att("bad-1")], async (id) => {
      reads.push(id);
      return bodies[reads.length - 1]!;
    });
    assert.deepEqual(kinds(t.host), ["chip"]);
    assert.equal(made.length, 0);
    await act(async () => {
      t.r.unmount();
      await tick();
    });
    const again = await render([att("bad-1")], async (id) => {
      reads.push(id);
      return bodies[reads.length - 1]!;
    });
    assert.deepEqual(reads, ["bad-1", "bad-1"]);
    assert.deepEqual(kinds(again.host), ["chip"]);
    await act(async () => {
      again.r.unmount();
      await tick();
    });
  });

  it("falls back to the file chip when the browser cannot decode the bytes", async () => {
    const t = await render([att("corrupt-1")], async () => new Blob(["\uFFFD\uFFFDPNG"], { type: "image/png" }));
    assert.deepEqual(kinds(t.host), ["thumb"]);
    const img = t.host.querySelector("img") as HTMLElement;
    await act(async () => {
      img.dispatchEvent(new Event("error"));
      await tick();
    });
    assert.deepEqual(kinds(t.host), ["chip"]);
    await act(async () => {
      t.r.unmount();
      await tick();
    });
  });

  it("never reads a non-image, and reads each id once across re-renders", async () => {
    const reads: string[] = [];
    const read = async (id: string) => {
      reads.push(id);
      return new Blob(["x"], { type: "image/png" });
    };
    const t = await render([att("lazy-2"), att("doc-1", "application/pdf")], read);
    await t.redraw();
    await t.redraw();
    assert.deepEqual(reads, ["lazy-2"]);
    assert.deepEqual(kinds(t.host), ["thumb", "chip"]);
    await act(async () => {
      t.r.unmount();
      await tick();
    });
  });
});

describe("Transcript rows", () => {
  const reply = (id: string, text: string) => ({
    id,
    role: "assistant" as const,
    parts: [
      { type: "text", id: `${id}-t0`, text },
      { type: "tool-bash", toolCallId: `c-${id}`, input: {}, state: "input-available" },
    ],
  });
  it("draws only the changed message while a reply streams, and every message again for a new tool renderer", async () => {
    const drawn: string[] = [];
    const renderer = (mark: string) => (m: { id: string }) => {
      drawn.push(m.id);
      return (
        <span key="tool">
          {mark}:{m.id};
        </span>
      );
    };
    const old = reply("old", "settled");
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host as unknown as Element);
    const draw = async (live: string, renderTool: ReturnType<typeof renderer>) => {
      await act(async () => {
        root!.render(
          <Transcript
            messages={[old, reply("live-t", live)]}
            hasMore={false}
            loadingEarlier={false}
            earlierCount={0}
            loadEarlier={async () => 0}
            renderTool={renderTool}
          />,
        );
        await tick();
      });
    };
    const first = renderer("one");
    await draw("a", first);
    drawn.length = 0;
    await draw("ab", first);
    assert.deepEqual([...new Set(drawn)], ["live-t"]);
    await draw("ab", renderer("two"));
    assert.ok(host.textContent!.includes("two:old;"), host.textContent!);
  });
});
