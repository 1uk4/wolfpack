/** Seam: the embedded KB reader (viewer panel body): Related and Backlinks links push onto the viewer stack instead of navigating (SH-11.7). */
import { mountView, unmountView } from "../../../testing/mount-view.tsx";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";

const { EntryView } = await import("./entry.tsx");

afterEach(unmountView);

const entry = {
  id: "kb-a-One0001",
  title: "One",
  body: "Body.",
  frontmatter: { related: ["kb-a-Two0002"] },
  wikilinks: [],
  backlinks: [{ id: "kb-a-Three03", title: "Three", via: "related" }],
};
const api = { kb: { getEntry: async () => entry } };
const click = (host: Element, href: string) => {
  const a = host.querySelector(`a[href="${href}"]`) as HTMLElement;
  assert.ok(a, `link ${href}`);
  const ev = Object.assign(new (window as any).Event("click", { bubbles: true, cancelable: true }), { button: 0 }) as Event;
  act(() => {
    a.dispatchEvent(ev);
  });
  return ev;
};

describe("embedded KB reader links", () => {
  it("a plain click on a related or backlink entry opens it through onOpen, without navigating", async () => {
    const opened: { kind: string; id: string }[] = [];
    const m = await mountView(<EntryView id="kb-a-One0001" embedded onOpen={(d) => opened.push(d)} />, { hash: "#/", api });
    assert.equal(click(m.host, "#/kb/entry?id=kb-a-Two0002").defaultPrevented, true);
    assert.equal(click(m.host, "#/kb/entry?id=kb-a-Three03").defaultPrevented, true);
    assert.deepEqual(opened, [
      { kind: "kb", id: "kb-a-Two0002" },
      { kind: "kb", id: "kb-a-Three03" },
    ]);
  });
  it("a modified click keeps the real href", async () => {
    const opened: unknown[] = [];
    const m = await mountView(<EntryView id="kb-a-One0001" embedded onOpen={(d) => opened.push(d)} />, { hash: "#/", api });
    const a = m.host.querySelector('a[href="#/kb/entry?id=kb-a-Two0002"]') as HTMLElement;
    const ev = Object.assign(new (window as any).Event("click", { bubbles: true, cancelable: true }), { button: 0, metaKey: true }) as Event;
    act(() => {
      a.dispatchEvent(ev);
    });
    assert.equal(ev.defaultPrevented, false);
    assert.deepEqual(opened, []);
  });
});
