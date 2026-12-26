import { button, location, mountView, text, tick, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";
import { V1ClientError } from "@wolfpack/client";

const { EntryPage, KnowledgePage } = await import("./index.tsx");

afterEach(unmountView);

const WORK = "work-alpha-Task001";
const ENTRY = {
  id: "kb-alpha-Entry001",
  title: "How releases work",
  domain: "alpha",
  frontmatter: { kind: "concept", maturity: "stable", section: "releases", related: [{ target: "kb-alpha-Other001", kind: "supersedes" }] },
  body: `Intro with [[kb-alpha-Other001]] and [[missing]] and ${WORK}.\n\n\`\`\`\n[[kb-alpha-Other001]]\n\`\`\`\n\nSee [docs](https://example.com/x) and [local](./x.md).`,
  wikilinks: [
    { target: "kb-alpha-Other001", exists: true },
    { target: "missing", exists: false },
  ],
  backlinks: [
    { id: "kb-alpha-Back0001", title: "Linking page", via: "wikilink" },
    { id: "kb-alpha-Back0002", title: "Related page", via: "related", relation: "see_also" },
  ],
};
const COMMITS = [
  {
    commit: "alpha:7",
    domain: "alpha",
    at: new Date().toISOString(),
    message: "curated two entries",
    revisions: { from: 7, to: 8 },
    files: [{ path: "a.md", op: "update" }],
    actor: "curator1",
  },
];

const ent = (id: string, sectionId: string | null, reads: number, reads30d: number) => ({
  id,
  title: `Title ${id}`,
  sectionId,
  reads,
  reads30d,
  hits: 1,
  first: null,
  last: reads ? Date.now() - 3 * 86_400_000 : null,
  lastHit: null,
  wolves: {},
  kinds: {},
  created: null,
  promoted: "2026-12-01T00:00:00.000Z",
  graduated: null,
  graduatedFrom: null,
});
const sec = (id: string, title: string, parentId: string | null, entries: number, reads30d: number, neverRead: number) => ({
  id,
  title,
  parentId,
  entries,
  reads: reads30d,
  reads30d,
  hits: 0,
  neverRead,
  neverReadShare: neverRead / entries,
  lastRead: null,
  lastPromoted: "2026-12-01T00:00:00.000Z",
  lastGraduated: null,
});
const USAGE = {
  domain: "alpha",
  map: 7,
  search: 4,
  entries: [ent("e-a", "s-kid", 5, 3), ent("e-b", "s-kid", 0, 0), ent("e-c", "s-top", 2, 2), ent("e-d", null, 0, 0)],
  sections: [sec("s-kid", "Kid", "s-top", 2, 3, 1), sec("s-top", "Top", null, 3, 5, 1)],
};

function fakeApi(o: { entry?: unknown; entryError?: Error; commits?: unknown[]; usage?: unknown; usageError?: unknown } = {}) {
  const calls = { entry: 0, search: [] as unknown[], commits: [] as unknown[] };
  const api = {
    kb: {
      listDomains: async () => ({ items: [{ id: "alpha" }, { id: "beta", name: "Beta" }], next: null }),
      listCommits: async (a?: unknown) => {
        calls.commits.push(a);
        return { items: o.commits ?? COMMITS, next: null };
      },
      search: async (a: unknown) => {
        calls.search.push(a);
        return { hits: [{ id: ENTRY.id, workspace: "alpha", title: ENTRY.title, summary: "About releases", score: 0.9 }], source: "hub" };
      },
      usage: async () => {
        if (o.usageError) throw o.usageError;
        return o.usage ?? USAGE;
      },
      getEntry: async () => {
        calls.entry++;
        if (o.entryError) throw o.entryError;
        return o.entry ?? ENTRY;
      },
    },
  };
  return { api, calls };
}

describe("Knowledge index on a fake SDK client", () => {
  it("lists the domains and recent changes, filters by ?domain=, and shows search hits that open the entry", async () => {
    const f = fakeApi();
    const m = await mountView(<KnowledgePage />, { hash: "#/kb?domain=beta", api: f.api });
    assert.match(text(m.host), /curated two entries/);
    assert.deepEqual((f.calls.commits[0] as { query: unknown }).query, { limit: 15, domain: "beta" });
    assert.deepEqual(
      [...m.host.querySelectorAll("select[aria-label=Domain] option")].map((o) => o.textContent),
      ["All domains", "alpha", "Beta"],
    );
    const input = m.host.querySelector("input[aria-label='Search the knowledge base']") as HTMLInputElement;
    input.value = "releases";
    await act(async () => {
      m.host
        .querySelector("form")!
        .dispatchEvent(new (globalThis.window as unknown as { Event: typeof Event }).Event("submit", { bubbles: true, cancelable: true }));
      await tick();
    });
    assert.deepEqual((f.calls.search[0] as { body: unknown }).body, { query: "releases", limit: 20, workspace: "beta" });
    assert.ok([...m.host.querySelectorAll("a")].some((a) => a.getAttribute("href") === "#/kb/entry?id=kb-alpha-Entry001"));
  });
});

describe("Recent changes rows", () => {
  it("lead with an icon labelled by the kind of change", async () => {
    const row = (commit: string, message: string, files: { path: string; op: string }[]) => ({
      commit,
      domain: "alpha",
      at: new Date().toISOString(),
      message,
      revisions: { from: 1, to: 2 },
      files,
      actor: "curator1",
    });
    const f = fakeApi({
      commits: [
        row("a:1", "Fresh title", [{ path: "a.md", op: "create" }]),
        row("a:2", "Folded title", [
          { path: "b.md", op: "update" },
          { path: "c.md", op: "create" },
        ]),
      ],
    });
    const m = await mountView(<KnowledgePage />, { hash: "#/kb", api: f.api });
    const rows = [...m.host.querySelectorAll("ul[aria-label='Recent changes'] li")];
    assert.deepEqual(
      rows.map((r) => r.querySelector("[role=img]")?.getAttribute("aria-label")),
      ["New entry", "Merged into an entry"],
    );
    assert.equal(rows[0]!.querySelector("[role=img]")?.getAttribute("title"), "New entry");
  });
});

describe("Knowledge entry page on a fake SDK client", () => {
  it("shows the facts, the body with resolved and unresolved wikilinks, a work id chip, related and grouped backlinks, and the graph link", async () => {
    const m = await mountView(<EntryPage />, { hash: `#/kb/entry?id=${ENTRY.id}`, api: fakeApi().api });
    const h = m.host;
    assert.equal(h.querySelector("h1")!.textContent, "How releases work");
    assert.deepEqual(
      [...h.querySelectorAll("[data-fact]")].map((e) => e.getAttribute("data-fact")),
      ["kind", "maturity"],
    );
    assert.deepEqual(
      [...h.querySelectorAll("[data-crumb]")].map((e) => e.textContent),
      ["alpha", "releases"],
    );
    const hrefs = [...h.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    assert.ok(hrefs.includes("#/kb/entry?id=kb-alpha-Other001"));
    assert.ok(hrefs.includes("#/kb?focus=ent:kb-alpha-Entry001"));
    assert.equal(h.querySelector("[data-unresolved]")?.getAttribute("title"), "No such entry");
    assert.equal(h.querySelector(`[data-work-id="${WORK}"]`)?.textContent, "Task001");
    assert.match(h.querySelector("pre")!.textContent ?? "", /\[\[kb-alpha-Other001\]\]/);
    const ext = [...h.querySelectorAll("a")].find((a) => a.getAttribute("href") === "https://example.com/x")!;
    assert.equal(ext.getAttribute("rel"), "noreferrer noopener");
    assert.ok(!hrefs.includes("./x.md"));
    assert.deepEqual(
      [...h.querySelectorAll("[data-via]")].map((e) => e.getAttribute("data-via")),
      ["wikilink", "related"],
    );
    assert.match(text(h), /supersedes/);
    assert.deepEqual(
      [...h.querySelectorAll("button")].map((b) => b.getAttribute("aria-label")),
      ["Copy code"],
    );
  });

  it("says what is wrong: not found, unavailable, or an error with Retry", async () => {
    const notFound = await mountView(<EntryPage />, {
      hash: "#/kb/entry?id=kb-alpha-Gone0001",
      api: fakeApi({ entryError: new V1ClientError("not_found", "no", undefined, undefined, 404) }).api,
    });
    assert.match(text(notFound.host), /No entry kb-alpha-Gone0001/);
    unmountView();
    const down = await mountView(<EntryPage />, {
      hash: "#/kb/entry?id=x",
      api: fakeApi({ entryError: new V1ClientError("machine_offline", "off", undefined, undefined, 503) }).api,
    });
    assert.match(text(down.host), /no wolf can read it right now/);
    unmountView();
    const bad = await mountView(<EntryPage />, { hash: "#/kb/entry?id=x", api: fakeApi({ entryError: new Error("boom") }).api });
    assert.match(text(bad.host), /Couldn't load entry/);
    assert.ok(button(bad.host, /Retry/));
  });

  it("in the desktop bundle says it reads the local copy, read-only, and a missing entry is 'Not in the local copy'", async () => {
    const m = await mountView(<EntryPage />, {
      hash: "#/kb/entry?id=kb-alpha-Gone0001",
      mode: "direct",
      api: fakeApi({ entryError: new V1ClientError("not_found", "no", undefined, undefined, 404) }).api,
    });
    assert.match(text(m.host), /Reading the local copy \(read-only\)/);
    assert.match(text(m.host), /Not in the local copy/);
  });

  it("refetches on kb.changed, and Esc goes back to the index when there is no history", async () => {
    const f = fakeApi();
    const m = await mountView(<EntryPage />, { hash: `#/kb/entry?id=${ENTRY.id}`, api: f.api });
    const before = f.calls.entry;
    await act(async () => {
      m.hub.emit("kb.changed", "kb.committed");
      await tick(400);
    });
    assert.equal(f.calls.entry, before + 1);
    await act(async () => {
      (globalThis.window as unknown as EventTarget).dispatchEvent(
        Object.assign(new (globalThis.window as unknown as { Event: typeof Event }).Event("keydown"), { key: "Escape", target: null }),
      );
      await tick();
    });
    assert.equal(location.hash, "#/kb");
  });
});

describe("Knowledge entry hardening", () => {
  it("renders only http, https and mailto links as anchors; other schemes become plain text", async () => {
    const body = "[x](javascript:alert(1)) [y](data:text/html,hi) [z](vbscript:x) [m](mailto:a@b.co) [h](http://example.com/p)";
    const m = await mountView(<EntryPage />, {
      hash: "#/kb/entry?id=e",
      api: fakeApi({ entry: { ...ENTRY, frontmatter: {}, backlinks: [], body, wikilinks: [] } }).api,
    });
    const hrefs = [...m.host.querySelectorAll("article a")].map((a) => a.getAttribute("href"));
    assert.deepEqual(hrefs, ["mailto:a@b.co", "http://example.com/p"]);
    assert.match(text(m.host), /x \[blocked\] y \[blocked\] z \[blocked\] m h/);
  });

  it("renders an entry that has no frontmatter, wikilinks or backlinks", async () => {
    const m = await mountView(<EntryPage />, {
      hash: "#/kb/entry?id=e",
      api: fakeApi({ entry: { id: "e", title: "Bare", domain: "alpha", body: "Just text." } }).api,
    });
    assert.equal(m.host.querySelector("h1")!.textContent, "Bare");
    assert.match(text(m.host), /Just text\./);
  });

  it("shows an unavailable knowledge base as a warning, not as an empty state", async () => {
    const m = await mountView(<EntryPage />, {
      hash: "#/kb/entry?id=x",
      api: fakeApi({ entryError: new V1ClientError("machine_offline", "off", undefined, undefined, 503) }).api,
    });
    assert.ok(m.host.querySelector("[role=alert]"));
  });

  it("shows a wikilink alias with underscores as written", async () => {
    const entry = { ...ENTRY, body: "See [[kb-alpha-Other001|snake_case]].", wikilinks: [{ target: "kb-alpha-Other001", alias: "snake_case", exists: true }] };
    const m = await mountView(<EntryPage />, { hash: "#/kb/entry?id=e", api: fakeApi({ entry }).api });
    const a = [...m.host.querySelectorAll("article a")].find((x) => x.getAttribute("href") === "#/kb/entry?id=kb-alpha-Other001")!;
    assert.equal(a.textContent, "snake_case");
  });

  it("Show raw shows the original body and Show formatted goes back", async () => {
    const entry = {
      ...ENTRY,
      body: `See [[kb-alpha-Other001|alias]].\n\n${"x".repeat(50_100)}`,
      wikilinks: [{ target: "kb-alpha-Other001", alias: "alias", exists: true }],
    };
    const m = await mountView(<EntryPage />, { hash: "#/kb/entry?id=e", api: fakeApi({ entry }).api });
    await act(async () => {
      button(m.host, /Show raw/)!.click();
      await tick();
    });
    assert.match(m.host.querySelector("article pre")!.textContent ?? "", /^See \[\[kb-alpha-Other001\|alias\]\]\./);
    await act(async () => {
      button(m.host, /Show formatted/)!.click();
      await tick();
    });
    assert.ok(button(m.host, /Show raw/));
  });
});

describe("Knowledge heading jumps", () => {
  const entry = { ...ENTRY, frontmatter: {}, backlinks: [], wikilinks: [], body: "Jump [there](#where-it-goes).\n\n## Where It Goes\n\nText." };
  function trackScroll(): string[] {
    const seen: string[] = [];
    const proto = (globalThis.window as unknown as { Element: { prototype: Record<string, unknown> } }).Element.prototype;
    proto.scrollIntoView = function (this: { id: string }) {
      seen.push(this.id);
    };
    return seen;
  }
  it("scrolls to the heading named by h= once the body has rendered", async () => {
    const seen = trackScroll();
    await mountView(<EntryPage />, { hash: "#/kb/entry?id=e&h=where-it-goes", api: fakeApi({ entry }).api });
    assert.deepEqual(seen, ["where-it-goes"]);
  });
  it("an in-page #fragment link scrolls inside the pane and leaves the hash route alone", async () => {
    const seen = trackScroll();
    const m = await mountView(<EntryPage />, { hash: "#/kb/entry?id=e", api: fakeApi({ entry }).api });
    const link = [...m.host.querySelectorAll("article a")].find((a) => a.getAttribute("href") === "#where-it-goes") as HTMLElement;
    await act(async () => {
      link.click();
      await tick();
    });
    assert.deepEqual(seen, ["where-it-goes"]);
    assert.equal(location.hash, "#/kb/entry?id=e");
  });
});

const { KnowledgeDock } = await import("../../graph/views/knowledge-dock.tsx");
const PANELS = ["kb", "memory", "activity"].map((id) => ({ id, label: id.toUpperCase(), view: () => <p data-body={id}>{id} body</p> }));
const tabsOf = (h: Element) => [...h.querySelectorAll("[role=tab]")].map((t) => `${t.textContent}:${t.getAttribute("aria-selected")}`);

describe("Knowledge page dock", () => {
  it("opens on the Knowledge tab by default", async () => {
    const m = await mountView(<KnowledgeDock layout="side" views={PANELS} open onClose={() => {}} focusNode={null} onFocusNode={() => {}} />, {
      hash: "#/kb",
      api: fakeApi().api,
    });
    assert.deepEqual(tabsOf(m.host), ["KB:true", "MEMORY:false", "ACTIVITY:false"]);
    assert.ok(m.host.querySelector("[data-body=kb]"));
  });
  it("?tab=memory selects Memory, and a tab click writes the tab to the address", async () => {
    const m = await mountView(<KnowledgeDock layout="side" views={PANELS} open onClose={() => {}} focusNode={null} onFocusNode={() => {}} />, {
      hash: "#/kb?tab=memory",
      api: fakeApi().api,
    });
    assert.deepEqual(tabsOf(m.host), ["KB:false", "MEMORY:true", "ACTIVITY:false"]);
    await act(async () => {
      button(m.host, /ACTIVITY/)!.click();
      await tick();
    });
    assert.match(location.hash, /^#\/kb\?tab=activity/);
  });
  it("offers only the panels it is given (a disabled system's tab is absent)", async () => {
    const m = await mountView(
      <KnowledgeDock layout="side" views={PANELS.filter((p) => p.id !== "memory")} open onClose={() => {}} focusNode={null} onFocusNode={() => {}} />,
      { hash: "#/kb", api: fakeApi().api },
    );
    assert.deepEqual(tabsOf(m.host), ["KB:true", "ACTIVITY:false"]);
  });
});

describe("Usage tables on the Knowledge index", () => {
  const rowsOf = (h: HTMLElement) =>
    [...h.querySelectorAll("tr[data-section]")].map((r) => [
      r.getAttribute("data-section"),
      ...[...r.querySelectorAll("td")].slice(1, 4).map((c) => c.textContent),
    ]);
  it("shows the section tree with the hub's subtree sums, the domain map and search counts, and an unplaced row", async () => {
    const m = await mountView(<KnowledgePage />, { hash: "#/kb?domain=alpha", api: fakeApi().api });
    assert.match(text(m.host), /Domain map views 7 · domain searches 4/);
    assert.deepEqual(rowsOf(m.host), [
      ["s-top", "3", "5", "33%"],
      ["s-kid", "2", "3", "50%"],
      ["__unplaced", "1", "0", "100%"],
    ]);
    assert.equal(m.host.querySelector("[role=status]"), null);
  });
  it("opens a section row to its own entries, each linking to the entry view", async () => {
    const m = await mountView(<KnowledgePage />, { hash: "#/kb?domain=alpha", api: fakeApi().api });
    await act(async () => {
      (m.host.querySelector("tr[data-section=s-kid] button") as HTMLButtonElement).click();
      await tick();
    });
    const rows = [...m.host.querySelectorAll("tr[data-entry]")];
    assert.deepEqual(
      rows.map((r) => r.getAttribute("data-entry")),
      ["e-a", "e-b"],
    );
    assert.equal(rows[0]!.querySelector("a")!.getAttribute("href"), "#/kb/entry?id=e-a");
    assert.deepEqual(
      [...rows[0]!.querySelectorAll("td")].slice(1, 3).map((c) => c.textContent),
      ["3", "5"],
    );
  });
  it("says no reads counted yet when every entry has zero reads, and keeps the table", async () => {
    const zero = { ...USAGE, entries: USAGE.entries.map((e) => ({ ...e, reads: 0, reads30d: 0, last: null })) };
    const m = await mountView(<KnowledgePage />, { hash: "#/kb?domain=alpha", api: fakeApi({ usage: zero }).api });
    assert.match(text(m.host), /No reads counted yet/);
    assert.equal(m.host.querySelectorAll("tr[data-section]").length, 3);
  });
  it("says usage counts are not available when the hub answers 404 or 503", async () => {
    for (const status of [404, 503]) {
      const m = await mountView(<KnowledgePage />, { hash: "#/kb?domain=alpha", api: fakeApi({ usageError: { status } }).api });
      assert.match(text(m.host), /Usage counts are not available on this hub yet/);
      assert.equal(m.host.querySelector("tr[data-section]"), null);
      unmountView();
    }
  });
});
