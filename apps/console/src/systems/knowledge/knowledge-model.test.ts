import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  UNRESOLVED_HREF,
  entryBreadcrumb,
  entryFacts,
  entryHref,
  groupBacklinks,
  headingSlug,
  kbRefs,
  rewriteWikilinks,
  shouldGoBackOnEscape,
  workIdFromHref,
} from "./index.ts";

describe("Knowledge model: wikilinks", () => {
  const links = [
    { target: "a", exists: true },
    { target: "gone", exists: false },
  ];
  it("links a found target to the hash entry address, marks a missing one unresolved, leaves code alone", () => {
    const src = "see [[a]] [[a|The A]] [[a#My Head]] and [[gone]] `[[a]]`\n```\n[[a]]\n```";
    assert.equal(
      rewriteWikilinks(src, links),
      `see [a](#/kb/entry?id=a) [The A](#/kb/entry?id=a) [a › My Head](#/kb/entry?id=a&h=my-head) and [gone](${UNRESOLVED_HREF}) \`[[a]]\`\n\`\`\`\n[[a]]\n\`\`\``,
    );
  });
  it("entryHref carries a heading slug as h, and none when the slug is empty", () => {
    assert.deepEqual([entryHref("a"), entryHref("a", "my-head"), entryHref("a", "")], ["#/kb/entry?id=a", "#/kb/entry?id=a&h=my-head", "#/kb/entry?id=a"]);
  });
  it("slugs headings like GitHub: punctuation dropped, underscores kept, punctuation-only is empty", () => {
    assert.deepEqual([headingSlug("Hello, World 2"), headingSlug("snake_case Head"), headingSlug("?!")], ["hello-world-2", "snake_case-head", ""]);
  });
});

describe("Knowledge model: entry facts and links", () => {
  it("facts keep display order; breadcrumb is domain then section; backlinks group wikilink first with empty groups dropped", () => {
    assert.deepEqual(entryFacts({ authority: "curated", kind: "concept", currency: { x: 1 } }), [
      { key: "kind", value: "concept" },
      { key: "authority", value: "curated" },
    ]);
    assert.deepEqual(
      entryBreadcrumb({ domain: "wolfpack", frontmatter: { section: "memory" } }).map((c) => c.label),
      ["wolfpack", "memory"],
    );
    const g = groupBacklinks([
      { id: "r", title: "R", via: "related" },
      { id: "w", title: "W", via: "wikilink" },
    ]);
    assert.deepEqual(
      g.map((x) => x.via),
      ["wikilink", "related"],
    );
    assert.deepEqual(
      groupBacklinks([{ id: "w", title: "W", via: "wikilink" }]).map((x) => x.via),
      ["wikilink"],
    );
  });
  it("finds kb-<domain>-<id> references once each, and a full work id behind a link", () => {
    assert.deepEqual(kbRefs("see kb-wolfpack-Tz00007 and kb-wolfpack-Tz00007, kb-alpha-AbCdEf1; not kb-x"), ["kb-wolfpack-Tz00007", "kb-alpha-AbCdEf1"]);
    assert.equal(workIdFromHref("work-wolfpack-RBlt7xJ"), "work-wolfpack-RBlt7xJ");
    assert.equal(workIdFromHref("https://example.com"), null);
  });
});

describe("Knowledge model: Esc", () => {
  const doc = (dialog: boolean) => ({ querySelector: () => (dialog ? ({} as Element) : null) });
  const key = (o: Record<string, unknown> = {}) =>
    ({ key: "Escape", defaultPrevented: false, metaKey: false, ctrlKey: false, altKey: false, isComposing: false, target: null, ...o }) as never;
  it("goes back on a plain Esc and not for dialogs, modifiers, inputs, IME, dictation or handled events", () => {
    assert.equal(shouldGoBackOnEscape(key(), doc(false), false), true);
    assert.equal(shouldGoBackOnEscape(key(), doc(true), false), false);
    assert.equal(shouldGoBackOnEscape(key({ ctrlKey: true }), doc(false), false), false);
    assert.equal(shouldGoBackOnEscape(key({ isComposing: true }), doc(false), false), false);
    assert.equal(shouldGoBackOnEscape(key({ defaultPrevented: true }), doc(false), false), false);
    assert.equal(shouldGoBackOnEscape(key(), doc(false), true), false);
    assert.equal(shouldGoBackOnEscape(key({ target: { tagName: "INPUT", closest: () => null } }), doc(false), false), false);
  });
});

import { changeKind } from "./model/index.ts";
describe("changeKind", () => {
  it("names a change by its file ops: all creates are new, any delete is removed, else merged", () => {
    assert.deepEqual(changeKind([{ path: "a", op: "create" }]), { kind: "new", label: "New entry" });
    assert.deepEqual(
      changeKind([
        { path: "a", op: "create" },
        { path: "b", op: "delete" },
      ]),
      { kind: "removed", label: "Removed" },
    );
    assert.deepEqual(
      changeKind([
        { path: "a", op: "create" },
        { path: "b", op: "update" },
      ]),
      { kind: "merged", label: "Merged into an entry" },
    );
  });
});
