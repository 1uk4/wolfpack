import { button, mountView, text, tick, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act, useState } from "react";

const { NewLoopWizard } = await import("./new-loop-wizard.tsx");

afterEach(unmountView);

function Host() {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        reopen
      </button>
      <NewLoopWizard open={open} domains={["personal"]} onClose={() => setOpen(false)} onCreated={() => setOpen(false)} />
    </>
  );
}

const Ev = (globalThis.window as unknown as { Event: typeof Event }).Event;
const set = (el: Element, value: string, ev: "change" | "input" = "change") => {
  Object.defineProperty(el, "value", { value, configurable: true }); // linkedom: a select's value is read-only
  if (ev === "input") {
    // linkedom has no oninput, so React's onChange for a textarea runs its fallback: focus, then a key event.
    Object.assign(el, { attachEvent() {}, detachEvent() {} });
    el.dispatchEvent(new Ev("focusin", { bubbles: true }));
    el.dispatchEvent(new Ev("keyup", { bubbles: true }));
  } else el.dispatchEvent(new Ev(ev, { bubbles: true }));
};
const click = async (b: HTMLButtonElement | undefined) => {
  await act(async () => {
    b!.click();
    await tick(15);
  });
};

describe("New loop wizard", () => {
  it("keeps a half-created loop across close and reopen: Finish resumes it and never creates a second one", async () => {
    let creates = 0;
    let failPrompt = true;
    const item = { loop: { repeat: "0 9 * * 1-5", whenBusy: "wait", ifOffline: "skip", enabled: false, lastRun: null } };
    const work = {
      postLoopDraft: async () => ({
        title: "Every morning, write a digest",
        prompt: "Write a digest",
        repeat: "0 9 * * 1-5",
        whenBusy: "wait",
        ifOffline: "skip",
        durationMinutes: 15,
      }),
      listLoops: async () => ({ timezone: "UTC", items: [] }),
      list: async () => ({ items: [{ id: "work-init", domain: "personal", kind: "initiative", title: "Loops" }], next: null }),
      get: async () => ({ item, etag: "e1" }),
      create: async () => {
        creates++;
        return { item: { id: "work-new1" } };
      },
      update: async (a: { body: object }) => {
        if (failPrompt && "section" in a.body) throw new Error("hub said no");
        return { item };
      },
    };
    const m = await mountView(<Host />, { hash: "#/loops", api: { work, wolves: { list: async () => ({ items: [{ name: "atlas", status: "active" }] }) } } });
    const doc = document.body;
    const [domain, wolf] = [...doc.querySelectorAll("select")];
    for (const [el, v, ev] of [
      [domain!, "personal", "change"],
      [wolf!, "atlas", "change"],
      [doc.querySelector("textarea")!, "Every morning, write a digest", "input"],
    ] as const) {
      await act(async () => {
        set(el, v, ev);
        await tick(15);
      });
    }
    await click(button(doc, /Next/));
    await act(async () => {
      await tick(50);
    });
    await tick();
    // The editor's Next is a submit button: linkedom's click does not submit, so submit its form.
    await act(async () => {
      doc.querySelector("form")!.dispatchEvent(new Ev("submit", { bubbles: true, cancelable: true }));
      await tick(15);
    });
    await click(button(doc, /Create/));
    assert.match(text(doc), /Created Every morning, write a digest, but .* failed: hub said no/);
    assert.equal(creates, 1);

    await act(async () => {
      document.dispatchEvent(Object.assign(new Ev("keydown", { bubbles: true }), { key: "Escape" }));
      await tick(15);
    });
    assert.equal(doc.querySelector("[role=dialog]"), null, "Escape closes the sheet");
    await act(async () => {
      [...m.host.querySelectorAll("button")].find((b) => b.textContent === "reopen")!.click();
      await tick(15);
    });
    assert.match(text(doc), /Created Every morning, write a digest, but .* failed/);
    failPrompt = false;
    await click(button(doc, /Finish/));
    assert.equal(creates, 1);
  });
});
