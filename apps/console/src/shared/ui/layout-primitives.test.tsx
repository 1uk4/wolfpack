/** Seam: src/shared/ui/layout.tsx rendered to markup. Misses real layout (browser check). */
import "../../testing/dom";
import React from "react";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ListRow, Page, PageBody, Section, TreeRow } from "./layout.tsx";

describe("TreeRow", () => {
  it("indents by level in 16px steps, shows the header once and nests children in a group", () => {
    const html = renderToStaticMarkup(
      <TreeRow level={2} header="Feature" expanded>
        <ListRow title="child task" />
      </TreeRow>,
    );
    assert.match(html, /aria-level="2"/);
    assert.match(html, /padding-left:calc\(2 \* var\(--space-4\)\)/);
    assert.equal(html.match(/Feature/g)?.length, 1);
    assert.match(html, /role="group"/);
  });
  it("hides children when collapsed", () => {
    const html = renderToStaticMarkup(
      <TreeRow level={0} header="Feature" expanded={false}>
        <ListRow title="child task" />
      </TreeRow>,
    );
    assert.doesNotMatch(html, /child task/);
    assert.match(html, /aria-expanded="false"/);
  });
});

describe("Page", () => {
  it("fills the width and caps only reading text at 72ch", () => {
    assert.doesNotMatch(
      renderToStaticMarkup(
        <Page>
          <PageBody>x</PageBody>
        </Page>,
      ),
      /max-w/,
    );
    assert.match(renderToStaticMarkup(<PageBody reading>x</PageBody>), /max-w-\[72ch\]/);
  });
  it("Section renders a labelled region with its heading", () => {
    assert.match(renderToStaticMarkup(<Section title="Machines">x</Section>), /<section[^>]*aria-label="Machines"/);
  });
});
