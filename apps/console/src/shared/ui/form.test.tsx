/** Seam: src/shared/ui/form.tsx rendered to markup and clicked in a linkedom document. Misses real focus and iOS zoom (browser check). */
import "../../testing/dom";
import React, { act } from "react";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { Field, Input, Select, Switch, Textarea } from "./form.tsx";

describe("Field", () => {
  it("labels the control and wires hint and error through aria-describedby, marking it invalid", () => {
    const html = renderToStaticMarkup(
      <Field label="Name" hint="Shown to others" error="Required">
        <Input defaultValue="" />
      </Field>,
    );
    const label = html.match(/<label[^>]*for="([^"]+)"/);
    assert.ok(label, "label has for");
    assert.match(html, new RegExp(`<input[^>]*id="${label![1]}"`));
    assert.match(html, /aria-invalid="true"/);
    const described = (html.match(/aria-describedby="([^"]+)"/)?.[1] ?? "").split(" ");
    assert.equal(described.length, 2);
    for (const id of described) assert.match(html, new RegExp(`id="${id}"`));
    assert.match(html, /role="alert"[^>]*>Required</);
  });
  it("has no aria-invalid or describedby when there is no hint or error", () => {
    const html = renderToStaticMarkup(
      <Field label="Name">
        <Input />
      </Field>,
    );
    assert.doesNotMatch(html, /aria-invalid|aria-describedby/);
  });
});

describe("inputs", () => {
  it("are 16px and 44px tall on phone and compact from md, with a border colour change on focus instead of an outline", () => {
    for (const html of [
      renderToStaticMarkup(<Input />),
      renderToStaticMarkup(<Textarea />),
      renderToStaticMarkup(
        <Select>
          <option>a</option>
        </Select>,
      ),
    ]) {
      assert.match(html, /text-base/);
      assert.match(html, /min-h-11/);
      assert.match(html, /md:text-sm/);
      assert.match(html, /outline-none/);
      assert.match(html, /focus:border-ring/);
    }
  });
});

describe("Switch", () => {
  it("is a switch button whose aria-checked follows clicks through onCheckedChange", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const seen: boolean[] = [];
    function Harness() {
      const [on, setOn] = React.useState(false);
      return (
        <Switch
          checked={on}
          onCheckedChange={(v) => {
            seen.push(v);
            setOn(v);
          }}
          aria-label="Notify"
        />
      );
    }
    const root = createRoot(host);
    act(() => root.render(<Harness />));
    const btn = host.querySelector("button")!;
    assert.equal(btn.getAttribute("role"), "switch");
    assert.equal(btn.getAttribute("aria-checked"), "false");
    act(() => btn.dispatchEvent(new (globalThis as any).Event("click", { bubbles: true })));
    assert.equal(btn.getAttribute("aria-checked"), "true");
    assert.deepEqual(seen, [true]);
    act(() => root.unmount());
  });
});
