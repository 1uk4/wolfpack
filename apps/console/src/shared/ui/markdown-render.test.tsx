/**
 * Seam: src/shared/ui MessageResponse / InlineMarkdown rendered to static HTML (react-dom/server, no DOM, effects never run).
 * Paragraph-nesting cases are ported from the wolfpack lines of the old render-md-blocks test; the rest are written from the spec.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { InlineMarkdown, MessageResponse } from "./message.tsx";

const render = (md: string) => renderToStaticMarkup(<MessageResponse mode="static">{md}</MessageResponse>);

describe("markdown: paragraph nesting (hydration)", () => {
  const cases = ["see <p>, <div>, and <ul> here", "x <p> y\n\nnormal para"];
  for (const md of cases) {
    it(`no p-in-p / block-in-p for ${JSON.stringify(md)}`, () => {
      const html = render(md);
      assert.doesNotMatch(html, /<p(?=[ >])(?:(?!<\/p>).)*?<(p|div|pre|ul|ol|table|blockquote|h[1-6])(?=[ >])/s);
    });
  }
  it("ordinary paragraphs stay <p>", () => {
    assert.match(render("hello\n\nworld"), /<p[ >]/);
  });
});

describe("markdown: text", () => {
  it("renders a single newline as a line break", () => assert.match(render("one\ntwo"), /one<br[^>]*>\s*two/));
  it("shows raw html as visible text instead of emitting it", () => {
    const html = render("a <script>alert(1)</script> b");
    assert.doesNotMatch(html, /<script/);
    assert.match(html, /&lt;script&gt;alert\(1\)/);
  });
  it("shows a prose <p> mention as visible text", () => assert.match(render("use <p> or <div> text"), /&lt;p&gt;/));
  it("drops unsafe link targets", () => {
    for (const md of ["[x](javascript:alert(1))", "<javascript:alert(1)>", "[x](data:text/html;base64,AAAA)"])
      assert.doesNotMatch(render(md), /href="(javascript|data):/i);
  });
  it("renders a markdown image as a plain link labelled with its alt text, never an img", () => {
    const html = render("![a cat](https://example.com/cat.png)");
    assert.doesNotMatch(html, /<img/);
    assert.match(html, /<a [^>]*href="https:\/\/example.com\/cat.png"[^>]*>a cat</);
  });
  it("opens external links in a new tab without opener", () => {
    const html = render("[docs](https://example.com/x)");
    assert.match(html, /target="_blank"/);
    assert.match(html, /rel="noopener noreferrer"/);
  });
  it("turns a full work id into a chip carrying the id", () => assert.match(render("see work-wolfpack-cEg92qS now"), /data-work-id="work-wolfpack-cEg92qS"/));
  it("never throws on an incomplete trailing fence", () => assert.match(render("text\n\n```ts\nconst a ="), /const a =/));
  it("renders a mermaid fence as plain code", () => {
    const html = render("```mermaid\ngraph TD; A-->B\n```");
    assert.match(html, /graph TD/);
    assert.match(html, /aria-label="Copy code"/);
    assert.doesNotMatch(html, /<svg[^>]*mermaid/i);
  });
});

describe("markdown: blocks", () => {
  it("gives a code fence a copy control in a named hover group", () => {
    const html = render("```js\nlet a = 1\n```");
    assert.match(html, /aria-label="Copy code"/);
  });
  it("gives a table a copy-as-markdown corner", () => assert.match(render("| a | b |\n|---|---|\n| 1 | 2 |"), /aria-label="Copy table as markdown"/));
  it("renders display math through KaTeX with a copy-TeX corner", () => {
    const html = render("$$\nx^2\n$$");
    assert.match(html, /katex/);
    assert.match(html, /aria-label="Copy TeX"/);
  });
  it("renders text math with single dollars", () => assert.match(render("so $x^2$ here"), /katex/));
  it("renders an alert quote as one callout without the marker line", () => {
    const html = render("> [!WARNING]\n> Mind the gap");
    assert.match(html, /data-alert="warning"/);
    assert.match(html, /Mind the gap/);
    assert.doesNotMatch(html, /\[!WARNING\]/);
  });
  it("drops the empty paragraph when the marker stands alone", () => assert.doesNotMatch(render("> [!NOTE]\n>\n> body"), /<p[^>]*>\s*<\/p>/));
  it("keeps a plain quote unboxed", () => assert.doesNotMatch(render("> just a quote"), /data-alert/));
});

describe("InlineMarkdown", () => {
  it("renders block markdown as phrasing only, so it can sit inside a button", () => {
    const html = renderToStaticMarkup(<InlineMarkdown>{"**bold** and `code`\n\n- item"}</InlineMarkdown>);
    assert.match(html, /<strong/);
    assert.doesNotMatch(html, /<(p|div|ul|li|button|a)[ >]/);
  });
});
