/** Seam: FrameReader rendered with a frame file: script injection, message validation, modal open/close, srcDoc stability. */
import { dom } from "../../../testing/dom.ts";
import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot } from "react-dom/client";

const { FrameReader } = await import("./frame-reader.tsx");
const PNG = "data:image/png;base64,AAAA";

const roots: Array<ReturnType<typeof createRoot>> = [];
afterEach(async () => {
  await act(async () => {
    for (const r of roots.splice(0)) r.unmount();
  });
});

async function mount(html: string) {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  roots.push(root);
  const read = async () => new Blob([html]);
  await act(async () => {
    root.render(<FrameReader path="a.html" read={read} />);
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 10));
  });
  const iframe = el.querySelector("iframe") as HTMLIFrameElement;
  const srcDoc = () => {
    const f = iframe as unknown as Record<string, unknown>;
    return String(iframe.getAttribute("srcDoc") ?? iframe.getAttribute("srcdoc") ?? f.srcDoc ?? "");
  };
  const send = async (data: unknown, source: unknown = iframe.contentWindow) => {
    await act(async () => {
      const ev = new dom.window.Event("message");
      Object.defineProperties(ev, { data: { value: data }, source: { value: source } });
      window.dispatchEvent(ev);
    });
  };
  return { iframe, send, root, srcDoc };
}
const msg = (src: string) => ({ type: "wolfpack:frame-image", src, index: 0, srcs: [src] });

describe("frame image modal", () => {
  it("injects the click script once, before </body>", async () => {
    const { srcDoc } = await mount("<body><img src='x'></body>");
    const doc = srcDoc();
    assert.equal(doc.split("wolfpack:frame-image").length - 1, 1);
    assert.ok(doc.indexOf("<script") < doc.indexOf("</body>"));
  });
  it("ignores other sources and non-data/blob src; opens on a valid message; closes by Esc, button, backdrop", async () => {
    const { send, srcDoc } = await mount("<p>hi</p>");
    const open = () => document.querySelector("[data-testid=frame-image-modal]");
    const isOpen = () => open() !== null;
    await send(msg(PNG), {});
    assert.equal(isOpen(), false);
    await send(msg("javascript:alert(1)"));
    await send(msg("http://x/a.png"));
    assert.equal(isOpen(), false);
    const before = srcDoc();
    await send(msg(PNG));
    assert.equal(document.querySelector("[data-testid=frame-image-modal-img]")?.getAttribute("src"), PNG);
    await act(async () => {
      document.dispatchEvent(Object.assign(new dom.window.Event("keydown", { bubbles: true }), { key: "Escape" }));
    });
    assert.equal(isOpen(), false);
    await send(msg(PNG));
    await act(async () => {
      document.querySelector("[aria-label='Close image']")!.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
    });
    assert.equal(isOpen(), false);
    await send(msg(PNG));
    open();
    const modal = document.querySelector("[data-testid=frame-image-scrim]") as HTMLElement;
    for (const t of ["pointerdown", "pointerup", "click"]) await act(async () => void modal.dispatchEvent(new dom.window.Event(t, { bubbles: true })));
    assert.equal(isOpen(), false);
    assert.equal(srcDoc(), before);
  });
});
