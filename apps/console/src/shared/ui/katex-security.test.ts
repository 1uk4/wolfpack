import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import katex from "katex";
import { InlineMarkdown } from "./message";

const LINK = "\\href{javascript:alert(1)}{x}";
const DATA = "\\htmlData{pwn=1}{x}";
const live = (html: string) => /href="javascript:/i.test(html) || /data-pwn/.test(html);
const direct = (tex: string, opts: Record<string, unknown> = {}) => katex.renderToString(tex, { throwOnError: false, ...opts });
const app = (tex: string) => renderToStaticMarkup(React.createElement(InlineMarkdown, null, `$${tex}$`));

/** Sets props on Object.prototype for one body, always removing them after. */
function polluted(props: Record<string, unknown>, body: () => void): void {
  for (const [k, v] of Object.entries(props)) Object.defineProperty(Object.prototype, k, { value: v, configurable: true, writable: true, enumerable: false });
  try {
    body();
  } finally {
    for (const k of Object.keys(props)) delete (Object.prototype as Record<string, unknown>)[k];
  }
}

describe("katex stays locked down under prototype pollution", () => {
  it("ignores trust set on Object.prototype, directly and in the app", () => {
    polluted({ trust: true }, () => {
      for (const tex of [LINK, DATA]) {
        assert.equal(live(direct(tex)), false, `direct ${tex}`);
        assert.equal(live(app(tex)), false, `app ${tex}`);
      }
    });
  });

  it("ignores trust inherited from a custom options object's prototype", () => {
    const opts = Object.create({ trust: true }) as Record<string, unknown>;
    assert.equal(live(direct(LINK, opts)), false);
    assert.equal(live(direct(DATA, opts)), false);
  });

  it("ignores inherited schema defaults, directly and in the app", () => {
    polluted({ displayMode: true, output: "mathml" }, () => {
      for (const html of [direct("x"), app("x")]) {
        assert.equal(html.includes("katex-display"), false);
        assert.equal(html.includes('class="katex-html"'), true);
      }
    });
  });

  it("ignores inherited schema processors, even with an own trust: false", () => {
    polluted({ processor: () => true, trust: true }, () => {
      const opts = Object.create({ processor: () => true, trust: true }) as Record<string, unknown>;
      opts.trust = false;
      assert.equal(live(direct(LINK, opts)), false);
      assert.equal(live(direct(DATA, { trust: false })), false);
    });
  });

  it("keeps an own trust: false and own restrictive callbacks restrictive", () => {
    polluted({ trust: true }, () => {
      assert.equal(live(direct(LINK, { trust: false })), false);
      assert.equal(live(direct(DATA, { trust: () => false })), false);
    });
  });

  it("ignores inherited builtin namespace entries", () => {
    polluted({ "\\evil": LINK }, () => {
      assert.equal(live(direct("\\evil")), false);
      assert.equal(live(app("\\evil")), false);
    });
  });

  it("does not restore a prototype macro as an own definition after a group", () => {
    const macros = Object.create({ "\\foo": "X" }) as Record<string, string>;
    direct("{\\def\\foo{Y}}\\foo", { macros });
    assert.equal(Object.hasOwn(macros, "\\foo"), false);
  });
});
