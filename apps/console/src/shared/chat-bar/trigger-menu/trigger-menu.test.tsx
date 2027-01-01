/** Seam: findTrigger, filterItems, and useTriggerMenu with TriggerMenu mounted over a textarea. Catches: where a trigger starts, what a query matches, which keys the menu takes and what a pick writes, the listbox wiring. Misses: layout, popover placement, outside clicks. */
import { mountView, unmountView, tick, text } from "../../../testing/mount-view.tsx";
import React, { act, useRef, useState } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { filterItems, findTrigger, type TriggerItem } from "./trigger.ts";

const { TriggerMenu } = await import("./trigger-menu.tsx");
const { useTriggerMenu } = await import("./use-trigger-menu.ts");

const mention = { char: "@", at: "word" } as const;
const skill = { char: "/", at: "start" } as const;

describe("findTrigger", () => {
  it("finds @ at the start or after whitespace, with the query and the whole word as the range", () => {
    assert.deepEqual(findTrigger("@al", 3, mention), { char: "@", query: "al", start: 0, end: 3 });
    assert.deepEqual(findTrigger("hi\n@alpha there", 6, mention), { char: "@", query: "al", start: 3, end: 9 });
    assert.equal(findTrigger("mail@alpha", 10, mention), null);
    assert.equal(findTrigger("@alpha ", 7, mention), null);
    assert.equal(findTrigger("@alpha", 0, mention), null);
  });
  it("ends the word before punctuation, and drops a word holding a second trigger character (a path)", () => {
    assert.deepEqual(findTrigger("@al, hi", 3, mention), { char: "@", query: "al", start: 0, end: 3 });
    assert.deepEqual(findTrigger("see @al.", 7, mention), { char: "@", query: "al", start: 4, end: 7 });
    assert.equal(findTrigger("/tmp/x", 6, skill), null);
    assert.equal(findTrigger("/tmp/x", 4, skill), null);
  });
  it("ends a query at punctuation or a trailing full stop, and keeps the characters names use", () => {
    assert.equal(findTrigger("thanks @beta,", 13, mention), null);
    assert.equal(findTrigger("thanks @beta.", 13, mention), null);
    assert.equal(findTrigger("@a_b-c.d", 8, mention)?.query, "a_b-c.d");
    assert.equal(findTrigger("@beta, hi", 5, mention)?.query, "beta");
  });
  it("finds / only as the first character of the field", () => {
    assert.deepEqual(findTrigger("/", 1, skill), { char: "/", query: "", start: 0, end: 1 });
    assert.equal(findTrigger("run /beta", 9, skill), null);
    assert.equal(findTrigger("\n/beta", 6, skill), null);
  });
});

describe("filterItems", () => {
  it("puts an exact label or inserted word ahead of earlier prefix matches, ignoring case", () => {
    const items = [
      { id: "1", label: "ship-it" },
      { id: "2", label: "Release", insert: "shipper" },
      { id: "3", label: "Ship" },
      { id: "4", label: "Send", insert: "shi" },
    ];
    const ids = (q: string) => filterItems(items, q).map((i) => i.id);
    assert.deepEqual(ids("ship"), ["3", "1", "2"]);
    assert.deepEqual(ids("SHI"), ["4", "1", "2", "3"]);
    assert.deepEqual(ids(""), ["1", "2", "3", "4"]);
  });
  it("lists name prefixes first, then names containing the query, ignoring case and descriptions", () => {
    const items = ["gamma-al", "Alpha", "beta", "albeta"].map((label) => ({ id: label, label, description: "al" }));
    assert.deepEqual(
      filterItems(items, "AL").map((i) => i.label),
      ["Alpha", "albeta", "gamma-al"],
    );
  });
});

const skills = [
  { id: "a", label: "alpha", description: "First one" },
  { id: "b", label: "beta" },
  { id: "g", label: "gamma" },
];

/** A field driving the menu, the way a composer does; `fell` collects the keys the menu left alone. */
type Field = { text: string; caret: number };
type Controls = { setField: (f: Field) => void; setItems: (i: readonly TriggerItem[]) => void };

function Harness({ start, fell, initial, controls }: { start: Field; fell: string[]; initial: readonly TriggerItem[]; controls: Controls }) {
  const [field, setField] = useState(start);
  const [items, setItems] = useState(initial);
  Object.assign(controls, { setField, setItems });
  const menu = useTriggerMenu({ rule: skill, items, ...field, onApply: setField });
  const box = useRef<HTMLDivElement>(null);
  return (
    <div ref={box}>
      <textarea
        value={field.text}
        data-value={field.text}
        data-caret={field.caret}
        readOnly
        {...menu.fieldProps}
        onKeyDown={(e) => {
          if (!menu.onKeyDown(e)) fell.push(e.key);
        }}
      />
      <TriggerMenu {...menu.menuProps} anchor={box} label="Skills" empty={<a href="#/settings">Add a skill</a>} />
    </div>
  );
}

async function mount(start: string, items: readonly TriggerItem[] = skills, caret = start.length) {
  const fell: string[] = [];
  const controls = {} as Controls;
  const { host } = await mountView(<Harness start={{ text: start, caret }} fell={fell} initial={items} controls={controls} />, { hash: "#/", api: {} });
  await act(() => tick());
  const doc = host.ownerDocument;
  const field = doc.querySelector("textarea") as unknown as HTMLTextAreaElement;
  // The field has focus, as it does while typing. Without input-event support in this DOM, React wants that (and IE's listeners) before a textarea keydown.
  Object.assign(field, { attachEvent: () => {}, detachEvent: () => {} });
  await act(async () => {
    field.dispatchEvent(new window.Event("focusin", { bubbles: true }));
  });
  const press = async (key: string, extra: Record<string, unknown> = {}) => {
    const e = new window.Event("keydown", { bubbles: true, cancelable: true });
    Object.assign(e, { key, ...extra });
    await act(async () => {
      field.dispatchEvent(e);
      await tick();
    });
  };
  const click = async (el: Element) => {
    await act(async () => {
      (el as HTMLElement).click();
      await tick();
    });
  };
  const options = () => [...doc.querySelectorAll('[role="option"]')];
  /** The label of the option the field points at. */
  const active = () => {
    const id = field.getAttribute("aria-activedescendant");
    const el = options().find((o) => o.getAttribute("id") === id);
    assert.equal(el?.getAttribute("aria-selected"), id ? "true" : undefined);
    return el ? text(el) : null;
  };
  const value = () => [field.getAttribute("data-value"), Number(field.getAttribute("data-caret"))];
  const change = async (fn: () => void) => {
    await act(async () => {
      fn();
      await tick();
    });
  };
  const type = (text: string, at = text.length) => change(() => controls.setField({ text, caret: at }));
  const setItems = (next: readonly TriggerItem[]) => change(() => controls.setItems(next));
  return { doc, field, fell, press, options, active, value, type, setItems, click };
}

describe("an item with its own inserted word", () => {
  afterEach(() => unmountView());

  it("is matched by that word as well as its label, prefixes first, and the pick writes it", async () => {
    const items = [
      { id: "1", label: "Old beta notes" },
      { id: "2", label: "Review", insert: "beta-review" },
    ];
    assert.deepEqual(
      filterItems(items, "beta").map((i) => i.id),
      ["2", "1"],
    );
    const m = await mount("/beta-r", items);
    await m.press("Enter");
    assert.deepEqual(m.value(), ["/beta-review ", 13]);
  });
});

describe("trigger menu", () => {
  afterEach(() => unmountView());

  it("is a named listbox the field points into, moved with up and down around both ends", async () => {
    const m = await mount("/");
    const list = m.doc.querySelector('[role="listbox"]')!;
    assert.equal(list.getAttribute("aria-label"), "Skills");
    assert.equal(m.field.getAttribute("aria-controls"), list.getAttribute("id"));
    assert.deepEqual(m.options().map(text), ["alphaFirst one", "beta", "gamma"]);
    assert.equal(m.active(), "alphaFirst one");
    await m.press("ArrowDown");
    assert.equal(m.active(), "beta");
    await m.press("ArrowUp");
    await m.press("ArrowUp");
    assert.equal(m.active(), "gamma");
    assert.deepEqual(m.fell, []);
  });

  it("writes the picked name over the trigger word on Enter, Tab or a click, with the caret after it", async () => {
    for (const key of ["Enter", "Tab"]) {
      const m = await mount("/be");
      await m.press(key);
      assert.deepEqual(m.value(), ["/beta ", 6]);
      assert.equal(m.options().length, 0);
      unmountView();
    }
    const m = await mount("/");
    await m.click(m.options()[2]!);
    assert.deepEqual(m.value(), ["/gamma ", 7]);
  });

  it("leaves other keys, modified keys and IME composition to the composer", async () => {
    const m = await mount("/");
    await m.press("x");
    await m.press("Enter", { shiftKey: true });
    await m.press("Tab", { shiftKey: true });
    await m.press("Enter", { metaKey: true });
    await m.press("Enter", { isComposing: true });
    assert.deepEqual(m.fell, ["x", "Enter", "Tab", "Enter", "Enter"]);
    assert.deepEqual(m.value(), ["/", 1]);
  });

  it("closes on Escape until the trigger is typed anew, and takes no key while closed", async () => {
    const m = await mount("/");
    await m.press("Escape");
    assert.equal(m.options().length, 0);
    assert.equal(m.field.getAttribute("aria-activedescendant"), null);
    await m.press("Enter");
    await m.press("Escape");
    assert.deepEqual(m.fell, ["Enter", "Escape"]);
    await m.type("");
    await m.type("/");
    assert.equal(m.options().length, 3);
  });

  it("shows the empty state when nothing matches and lets Enter through", async () => {
    const m = await mount("/zz");
    assert.equal(text(m.doc.querySelector('a[href="#/settings"]')!), "Add a skill");
    await m.press("Enter");
    assert.deepEqual(m.fell, ["Enter"]);
    await m.press("Escape");
    assert.ok(m.doc.querySelector('a[href="#/settings"]') === null);
  });

  it("keeps the highlight on its item when items arrive or reorder while open", async () => {
    const m = await mount("/", skills.slice(1));
    assert.equal(m.active(), "beta");
    await m.setItems(skills);
    assert.equal(m.active(), "beta");
    await m.press("ArrowDown");
    await m.setItems([...skills].reverse());
    await m.press("Enter");
    assert.deepEqual(m.value(), ["/gamma ", 7]);
  });

  it("starts at the top again for a new query and for a fresh trigger", async () => {
    const m = await mount("/");
    await m.press("ArrowDown");
    await m.type("/a");
    await m.type("/");
    assert.equal(m.active(), "alphaFirst one");
    await m.press("ArrowDown");
    await m.type("");
    await m.type("/");
    assert.equal(m.active(), "alphaFirst one");
  });

  it("stays closed when the caret returns to a picked word, until the word is edited", async () => {
    const m = await mount("/al");
    await m.press("Enter");
    await m.type("/alpha ", 6);
    await m.press("Enter");
    assert.deepEqual(m.fell, ["Enter"]);
    await m.type("/alph ", 5);
    assert.equal(m.options().length, 1);
  });

  it("replaces the whole word from mid-word and keeps what follows, adding no space before punctuation and staying on its line", async () => {
    for (const [from, caret, to, at] of [
      ["/bxx rest", 2, "/beta rest", 6],
      ["/be, rest", 3, "/beta, rest", 5],
      ["/be\nrest", 3, "/beta \nrest", 6],
    ] as const) {
      const m = await mount(from, skills, caret);
      await m.press("Enter");
      assert.deepEqual(m.value(), [to, at]);
      unmountView();
    }
  });

  it("leaves a key the Safari IME is composing with", async () => {
    const m = await mount("/");
    await m.press("Enter", { keyCode: 229 });
    assert.deepEqual(m.fell, ["Enter"]);
  });

  it("announces the empty state in a region that is there before the text is", async () => {
    const m = await mount("");
    const region = m.doc.querySelector('[role="status"]');
    assert.equal(region?.textContent, "");
    await m.type("/zz");
    assert.ok(m.doc.querySelector('[role="status"]') === region);
    assert.equal(m.doc.querySelector('[role="status"]')?.textContent, "Add a skill");
  });
});
