/** Seam: src/systems/thread/model/find-dom: matches in the displayed text of marked roots, and the highlight styles. Hidden-by-CSS is browser-verified. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { clearFindHighlights, findDomMatches, injectFindStyles } from "./find-dom.ts";

const page = (html: string) => parseHTML(`<html><body>${html}</body></html>`).document;
/** The matched text of each match, segments joined: what a reader sees highlighted. */
const texts = (doc: ReturnType<typeof page>, q: string) =>
  findDomMatches(doc, q).map((m) => m.segments.map((s) => (s.node.data as string).slice(s.start, s.end)).join(""));

describe("findDomMatches", () => {
  it("matches across inline markup but never across a block boundary", () => {
    const doc = page(`<div data-find-root><p>the <b>la</b>mp is <em>lit</em></p><p>la</p><p>mp</p></div>`);
    assert.deepEqual(texts(doc, "lamp"), ["lamp"]);
    assert.equal(findDomMatches(doc, "lamp")[0]!.segments.length, 2);
  });

  it("searches only the marked roots", () => {
    const doc = page(`<nav>lamp</nav><div data-find-root><p>lamp</p></div><textarea>lamp</textarea>`);
    assert.deepEqual(texts(doc, "lamp"), ["lamp"]);
  });

  it("skips hidden subtrees: hidden attribute, menus, the MathML twin of KaTeX, textareas and a closed details body", () => {
    const doc = page(
      `<div data-find-root><p>lamp</p><p hidden>lamp</p><div role="menu">lamp</div><span class="katex"><span class="katex-mathml">lamp</span><span class="katex-html">lamp</span></span><textarea>lamp</textarea><details><summary>lamp</summary>lamp</details><details open><summary>x</summary>lamp</details></div>`,
    );
    // visible: the paragraph, the katex-html copy, the closed details' summary, the open details' body
    assert.equal(findDomMatches(doc, "lamp").length, 4);
  });

  it("collapses whitespace outside code and keeps it literal inside (a query is single-spaced, so it cannot match a double space in code)", () => {
    const doc = page(`<div data-find-root><p>a  \n\t b</p><pre><code>c  d</code></pre></div>`);
    assert.deepEqual(texts(doc, "a b"), ["a  \n\t b"]);
    assert.deepEqual(texts(doc, "c d"), []);
  });

  it("keeps a match on the same text node when text is appended after it", () => {
    const doc = page(`<div data-find-root><p>lamp</p></div>`);
    const before = findDomMatches(doc, "lamp")[0]!.segments[0]!;
    (before.node as { data: string }).data += " and more";
    const after = findDomMatches(doc, "lamp")[0]!.segments[0]!;
    assert.equal(after.node, before.node);
    assert.deepEqual([after.start, after.end], [0, 4]);
  });

  it("returns nothing for an empty query", () => {
    assert.deepEqual(findDomMatches(page(`<div data-find-root><p>lamp</p></div>`), ""), []);
  });
});

describe("find highlights", () => {
  it("injects the highlight rules once", () => {
    const doc = page("");
    injectFindStyles(doc as never);
    injectFindStyles(doc as never);
    const styles = doc.querySelectorAll("style[data-find-styles]");
    assert.equal(styles.length, 1);
    assert.match(styles[0]!.textContent ?? "", /::highlight\(thread-find\)/);
    assert.match(styles[0]!.textContent ?? "", /::highlight\(thread-find-active\)/);
  });

  it("clearing is safe where CSS.highlights does not exist", () => {
    assert.doesNotThrow(() => clearFindHighlights());
  });
});
