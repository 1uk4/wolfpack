/** Seam: the Knowledge entry page inside a pane (PaneHost with the standard header): the entry title and "Open in graph" go to the header, and the view draws no title of its own. */
import { location, mountView, unmountView } from "../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

const mem = new Map<string, string>();
const hist = {
  state: null as unknown,
  pushState(s: unknown, _t: string, url: string) {
    hist.state = s;
    location.hash = url;
  },
  replaceState(s: unknown, _t: string, url: string) {
    hist.state = s;
    location.hash = url;
  },
};
const matchMedia = (query: string) => ({ matches: /min-width:\s*768/.test(query), media: query, addEventListener() {}, removeEventListener() {} });
const win = globalThis.window as unknown as Record<string, unknown>;
Object.assign(win, {
  history: hist,
  matchMedia,
  localStorage: {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
  },
});
Object.assign(globalThis, { matchMedia });

const { PaneHost } = await import("./pane-host.tsx");
const { PaneProvider } = await import("./pane-context.tsx");
const { EntryPage, KnowledgePage } = await import("../../systems/knowledge/views/index.tsx");
type Systems = Parameters<typeof PaneHost>[0]["systems"];

const systems = [{ id: "knowledge", nav: [], routes: [{ id: "entry", path: "/kb/entry", title: "Entry", view: EntryPage }] }] as unknown as Systems;
const ENTRY = { id: "kb-alpha-Entry001", title: "How releases work", domain: "alpha", frontmatter: {}, body: "Body text.", wikilinks: [], backlinks: [] };

afterEach(() => {
  unmountView();
  mem.clear();
});

describe("Knowledge index in a pane header", () => {
  it("shows the title once, in the pane header, with the read-only line beside it", async () => {
    const index = [{ id: "knowledge", nav: [], routes: [{ id: "index", path: "/kb", title: "Knowledge", view: KnowledgePage }] }] as unknown as Systems;
    const api = { kb: { listDomains: async () => ({ items: [], next: null }), listCommits: async () => ({ items: [], next: null }) } };
    const m = await mountView(
      <PaneProvider systems={index}>
        <PaneHost systems={index} />
      </PaneProvider>,
      { hash: "#/kb", api },
    );
    assert.equal(m.host.querySelectorAll("h1").length, 1);
    assert.equal(m.host.querySelector("header h1")?.textContent, "Knowledge");
    assert.match(m.host.querySelector("header")?.textContent ?? "", /Read-only\. Entries are written by the wolves\./);
  });
});

describe("Knowledge entry in a pane header", () => {
  it("shows the entry title and Open in graph in the header, and draws no title or top row in the view", async () => {
    const m = await mountView(
      <PaneProvider systems={systems}>
        <PaneHost systems={systems} />
      </PaneProvider>,
      { hash: `#/kb/entry?id=${ENTRY.id}`, api: { kb: { getEntry: async () => ENTRY } } },
    );
    const header = m.host.querySelector("header")!;
    assert.equal(header.querySelector("h1")?.textContent, "How releases work");
    assert.equal(header.querySelector('[data-slot="actions"] a')?.getAttribute("href"), "#/kb?focus=ent:kb-alpha-Entry001");
    const page = m.host.querySelector('[data-testid="entry-page"]')!;
    assert.equal(page.querySelector("h1"), null);
    assert.equal(page.querySelector('a[href="#/kb?focus=ent:kb-alpha-Entry001"]'), null);
    assert.match(page.textContent ?? "", /Body text\./);
  });
});
