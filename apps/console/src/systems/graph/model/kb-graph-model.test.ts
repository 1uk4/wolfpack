/**
 * The KB graph model (src/core/graph/kb-graph-model.ts): domain colours, node
 * styles, glow groups, canvas mapping, search, cards, the focus param.
 * Pure — no DOM.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DOMAIN_PALETTE,
  NEUTRAL_NODE_COLOR,
  PINNED_DOMAIN_SLOTS,
  WORK_RING_WEIGHT,
  depthOf,
  describeNode,
  domainColors,
  domainHue,
  factoryClusters,
  factoryShade,
  kbShade,
  hexToHsl,
  filterDomain,
  filterDenTopics,
  filterEmptyFactory,
  filterWorkLayer,
  filterWorkspaces,
  focusRemedy,
  focusStep,
  groupClusters,
  hashString,
  isNodeVisible,
  searchNodes,
  workFullId,
  nodeStyle,
  normalizeHex,
  parseFocusParam,
  toCanvasData,
  visibleNodeIds,
} from "./kb-graph-model.ts";
import type { KbGraph, KbGraphNode } from "./kb-types.ts";

const node = (n: Partial<KbGraphNode> & Pick<KbGraphNode, "id" | "kind">): KbGraphNode => ({
  label: n.id,
  depth: ({ domain: 0, factory: 1, section: 1, entry: 2, work: 3, "den-topic": 4 } as const)[n.kind],
  ...n,
});

/** Two domains; wolfpack has a section tree, an entry-less orphan entry, work, a den topic. */
function fixture(): KbGraph {
  return {
    nodes: [
      node({ id: "dom:wolfpack", kind: "domain", label: "Wolfpack", domain: "wolfpack" }),
      node({ id: "dom:acme", kind: "domain", label: "Acme", domain: "acme" }),
      node({ id: "fac:wolfpack", kind: "factory", label: "Factory", domain: "wolfpack" }),
      node({ id: "sec:arch", kind: "section", label: "Architecture", domain: "wolfpack", sectionId: "arch", summary: "How it fits" }),
      node({ id: "sec:arch-sub", kind: "section", label: "Memory", domain: "wolfpack", sectionId: "arch-sub" }),
      node({
        id: "ent:e1",
        kind: "entry",
        label: "Entry one",
        domain: "wolfpack",
        sectionId: "arch",
        summary: "First",
        maturity: "stable",
        entryKind: "decision",
      }),
      node({ id: "ent:e2", kind: "entry", label: "Entry two", domain: "wolfpack", sectionId: "arch-sub" }),
      node({ id: "ent:orphan", kind: "entry", label: "Orphan", domain: "wolfpack" }),
      node({ id: "ent:s1", kind: "entry", label: "Snap entry", domain: "acme" }),
      node({ id: "work:w1", kind: "work", label: "Feature", domain: "wolfpack", stage: "in_build", workKind: "feature" }),
      node({ id: "work:w2", kind: "work", label: "Task", domain: "wolfpack", stage: "plan", workKind: "task", assignee: "howler" }),
      node({ id: "work:w3", kind: "work", label: "Old", domain: "wolfpack", stage: "shipped", archived: true }),
      node({ id: "den:alpha:t1", kind: "den-topic", label: "Topic", wolf: "alpha", promotable: false, summary: "private" }),
      node({ id: "den:alpha:t2", kind: "den-topic", label: "Topic 2", wolf: "alpha" }),
    ],
    edges: [
      { source: "dom:wolfpack", target: "sec:arch", kind: "hierarchy" },
      { source: "sec:arch", target: "sec:arch-sub", kind: "hierarchy" },
      { source: "sec:arch", target: "ent:e1", kind: "hierarchy" },
      { source: "sec:arch-sub", target: "ent:e2", kind: "hierarchy" },
      { source: "dom:wolfpack", target: "ent:orphan", kind: "hierarchy" },
      { source: "work:w2", target: "work:w1", kind: "partOf" },
      { source: "work:w2", target: "work:w3", kind: "dependsOn" },
      { source: "dom:wolfpack", target: "fac:wolfpack", kind: "hierarchy" },
      { source: "fac:wolfpack", target: "work:w1", kind: "hierarchy" },
      { source: "work:w1", target: "work:w2", kind: "hierarchy" },
      { source: "ent:e1", target: "ent:missing", kind: "hierarchy" },
      { source: "ent:e1", target: "ent:e1", kind: "hierarchy" },
      { source: "dom:wolfpack", target: "sec:arch", kind: "hierarchy" },
    ],
    layers: { archivedWork: true, denTopics: true },
    domain: null,
    domains: [
      { name: "wolfpack", label: "Wolfpack" },
      { name: "acme", label: "Acme", color: "#ABCDEF" },
    ],
    generated: "2026-10-27T00:00:00.000Z",
  };
}

describe("domainHue", () => {
  it("is stable: pinned domains take their palette slot, unknown ones a hash hue", () => {
    assert.equal(domainHue("wolfpack"), DOMAIN_PALETTE[PINNED_DOMAIN_SLOTS.wolfpack!]);
    assert.equal(domainHue("personal"), DOMAIN_PALETTE[PINNED_DOMAIN_SLOTS.personal!]);
    assert.notEqual(domainHue("acme"), DOMAIN_PALETTE[0], "an unpinned domain does not take the first slot's colour");
    const a = domainHue("research");
    assert.equal(domainHue("research"), a, "same name, same colour");
    assert.match(a, /^#[0-9a-f]{6}$/);
    assert.notEqual(domainHue("research"), domainHue("finance"), "different names differ");
  });

  it("does not depend on which other domains exist (no order effects)", () => {
    const alone = domainColors({ domains: [{ name: "alpha", label: "a" }], nodes: [] }).get("alpha");
    const crowd = domainColors({
      domains: [
        { name: "zeta", label: "z" },
        { name: "alpha", label: "a" },
        { name: "wolfpack", label: "w" },
      ],
      nodes: [],
    }).get("alpha");
    assert.equal(alone, crowd);
  });

  it("the payload override wins and is normalised; a bad override falls back", () => {
    assert.equal(domainHue("wolfpack", "#ABCDEF"), "#abcdef");
    assert.equal(domainHue("wolfpack", "#fa0"), "#ffaa00");
    assert.equal(domainHue("wolfpack", "red"), DOMAIN_PALETTE[0]);
    assert.equal(domainHue("wolfpack", null), DOMAIN_PALETTE[0]);
  });

  it("domainColors applies overrides and covers domains only nodes mention", () => {
    const colors = domainColors(fixture());
    assert.equal(colors.get("acme"), "#abcdef");
    assert.equal(colors.get("wolfpack"), DOMAIN_PALETTE[0]);
    const extra = domainColors({ domains: [], nodes: [node({ id: "ent:x", kind: "entry", domain: "ghost" })] });
    assert.equal(extra.get("ghost"), domainHue("ghost"));
  });

  it("the palette is large and distinct; hash and hex helpers behave", () => {
    assert.ok(DOMAIN_PALETTE.length >= 16);
    assert.equal(new Set(DOMAIN_PALETTE).size, DOMAIN_PALETTE.length);
    assert.equal(hashString("a"), hashString("a"));
    assert.notEqual(hashString("a"), hashString("b"));
    assert.equal(normalizeHex("#FFF"), "#ffffff");
    assert.equal(normalizeHex("ffffff"), null);
    assert.equal(normalizeHex(5), null);
  });
});

describe("nodeStyle (kind by size and style)", () => {
  const style = (kind: KbGraphNode["kind"], stage?: string) => nodeStyle({ kind, stage });

  it("domains largest, then sections, then entries, den topics smallest", () => {
    const r = (k: KbGraphNode["kind"]) => style(k).radius;
    assert.ok(r("domain") > r("section") && r("section") > r("entry") && r("entry") > r("den-topic"));
  });

  it("entries and sections are filled discs; work items are hollow rings", () => {
    assert.equal(style("entry").shape, "disc");
    assert.equal(style("section").shape, "disc");
    assert.equal(style("domain").shape, "disc");
    assert.equal(style("work", "plan").shape, "ring");
    assert.ok(style("work", "plan").ring > 0);
    assert.equal(style("entry").ring, 0);
  });

  it("outlined work (not shipped / in build) has an outline weight that grows with the stage; an archived item (the flag) is dimmed whatever its stage", () => {
    const w = (stage: string) => style("work", stage).ring;
    assert.ok(w("idea") < w("plan") && w("plan") < w("approved"));
    assert.equal(nodeStyle({ kind: "work", stage: "plan", archived: true }).dim, true);
    assert.equal(style("work", "plan").dim, false);
    assert.equal(Object.keys(WORK_RING_WEIGHT).length, 7);
    assert.ok(style("work", "weird-stage").ring > 0, "unknown stage still gets a ring");
    assert.ok(style("work", undefined).ring > 0);
  });

  it("den topics are dimmed; nothing else is", () => {
    assert.equal(style("den-topic").dim, true);
    assert.equal(style("entry").dim, false);
    assert.equal(style("domain").dim, false);
  });

  it("domains label only after zooming further in than entries", () => {
    assert.ok(style("domain").labelGate < style("entry").labelGate);
    assert.equal(style("entry").labelGate, 1);
  });
});

describe("depthOf", () => {
  it("follows the payload hierarchy; falls back to the kind", () => {
    assert.deepEqual(
      (["domain", "section", "entry", "work", "den-topic"] as const).map((kind) => depthOf({ kind, depth: undefined as unknown as 0 })),
      [0, 1, 2, 3, 4],
    );
    assert.equal(depthOf({ kind: "entry", depth: 3 }), 3);
    assert.equal(depthOf({ kind: "entry", depth: 99 as unknown as 4 }), 4, "clamped");
    assert.equal(depthOf({ kind: "work", depth: Number.NaN as unknown as 3 }), 3);
  });
});

describe("groupClusters", () => {
  const g = fixture();
  const ids = (cs: ReturnType<typeof groupClusters>) => cs.map((c) => c.id);

  it("by domain: one region per domain plus one per wolf's den", () => {
    const cs = groupClusters(g, "domain");
    assert.deepEqual(ids(cs), ["den:alpha", "dom:acme", "dom:wolfpack"]);
    const wolfpack = cs.find((c) => c.id === "dom:wolfpack")!;
    assert.equal(wolfpack.label, "Wolfpack");
    assert.ok(wolfpack.members.includes("dom:wolfpack") && wolfpack.members.includes("ent:e1") && wolfpack.members.includes("work:w1"));
    assert.ok(!wolfpack.members.includes("den:alpha:t1"), "den topics stay out of domain groups");
    assert.equal(cs.find((c) => c.id === "den:alpha")!.color, NEUTRAL_NODE_COLOR);
  });

  it("by section: sections own their entries; the rest stays with the domain", () => {
    const cs = groupClusters(g, "section");
    assert.deepEqual(ids(cs), ["den:alpha", "dom:acme", "dom:wolfpack", "sec:arch", "sec:arch-sub"]);
    assert.deepEqual(cs.find((c) => c.id === "sec:arch")!.members.sort(), ["ent:e1", "sec:arch"]);
    assert.deepEqual(cs.find((c) => c.id === "sec:arch-sub")!.members.sort(), ["ent:e2", "sec:arch-sub"]);
    const dom = cs.find((c) => c.id === "dom:wolfpack")!;
    assert.ok(["dom:wolfpack", "ent:orphan", "work:w1", "work:w2", "work:w3"].every((m) => dom.members.includes(m)));
    assert.equal(cs.find((c) => c.id === "sec:arch")!.label, "Architecture");
  });

  it("regions take the domain's hue (override included), matching node fill", () => {
    const colors = domainColors(g);
    for (const mode of ["domain", "section"] as const) {
      for (const c of groupClusters(g, mode)) {
        if (c.id.startsWith("den:")) continue;
        const members = g.nodes.filter((n) => c.members.includes(n.id));
        assert.ok(
          members.every((m) => kbShade(colors.get(m.domain!)!) === c.color),
          `${mode} ${c.id}`,
        );
      }
    }
  });

  it("groups under two members are dropped; output is sorted and deterministic", () => {
    const cs = groupClusters(
      {
        domains: [],
        nodes: [
          node({ id: "dom:solo", kind: "domain", domain: "solo" }),
          node({ id: "ent:a", kind: "entry", domain: "b" }),
          node({ id: "ent:b", kind: "entry", domain: "b" }),
        ],
      },
      "domain",
    );
    assert.deepEqual(ids(cs), ["dom:b"]);
    assert.deepEqual(groupClusters(g, "domain"), groupClusters(g, "domain"));
  });

  it("an entry naming a section the payload lacks falls back to its domain", () => {
    const cs = groupClusters(
      { domains: [], nodes: [node({ id: "ent:a", kind: "entry", domain: "d", sectionId: "gone" }), node({ id: "ent:b", kind: "entry", domain: "d" })] },
      "section",
    );
    assert.deepEqual(ids(cs), ["dom:d"]);
  });
});

describe("toCanvasData", () => {
  const data = toCanvasData(fixture(), { groupBy: "domain" });

  it("every node carries its domain colour, style and label", () => {
    const e1 = data.nodes.find((n) => n.id === "ent:e1")!;
    assert.equal(e1.color, DOMAIN_PALETTE[0]);
    assert.equal(e1.shape, "disc");
    assert.equal(e1.label, "Entry one");
    assert.equal(data.nodes.find((n) => n.id === "ent:s1")!.color, "#abcdef", "override flows to nodes");
    assert.equal(data.nodes.find((n) => n.id === "den:alpha:t1")!.color, NEUTRAL_NODE_COLOR);
    const w1 = data.nodes.find((n) => n.id === "work:w1")!;
    assert.equal(w1.shape, "disc", "in_build work is a bright filled disc");
    const w2 = data.nodes.find((n) => n.id === "work:w2")!;
    assert.equal(w2.shape, "ring");
    assert.equal(w2.ring, WORK_RING_WEIGHT.plan);
  });

  it("edges: only the structural hierarchy is drawn; dangling ends, self loops and duplicates are dropped", () => {
    assert.equal(data.edges.length, 9); // + fac -> Work Items
    assert.ok(!data.edges.some((e) => e.to === "ent:missing" || e.from === e.to));
    assert.equal(data.edges.filter((e) => e.from === "dom:wolfpack" && e.to === "sec:arch").length, 1);
    // partOf mirrors the hierarchy and dependsOn is a cross-link: neither is drawn.
    assert.ok(!data.edges.some((e) => e.from === "work:w2" && (e.to === "work:w1" || e.to === "work:w3")));
    // the Factory hangs off its domain, root work off its Work Items node, child work off its parent
    const has = (from: string, to: string) => data.edges.some((e) => e.from === from && e.to === to);
    assert.ok(has("dom:wolfpack", "fac:wolfpack") && has("fac:wolfpack", "facw:wolfpack") && has("facw:wolfpack", "work:w1") && has("work:w1", "work:w2"));
  });

  it("depths follow the hierarchy; clusters follow groupBy", () => {
    assert.equal(data.depths.get("dom:wolfpack"), 0);
    assert.equal(data.depths.get("sec:arch"), 1);
    assert.equal(data.depths.get("ent:e1"), 2);
    assert.equal(data.depths.get("work:w1"), 2); // loose feature: Factory 1 → work 2
    assert.equal(data.depths.get("den:alpha:t1"), 4);
    assert.deepEqual(
      data.clusters.map((c) => c.id),
      ["den:alpha", "dom:acme", "dom:wolfpack"],
    );
    assert.ok(toCanvasData(fixture(), { groupBy: "section" }).clusters.some((c) => c.id === "sec:arch"));
  });

  it("duplicate node ids collapse to the first", () => {
    const g = fixture();
    g.nodes.push({ ...g.nodes[0]!, label: "dup" });
    assert.equal(toCanvasData(g, { groupBy: "domain" }).nodes.filter((n) => n.id === "dom:wolfpack").length, 1);
  });
});

describe("search", () => {
  const g = fixture();
  it("empty query matches everything; matching is case-insensitive over label/id/summary/domain/stage", () => {
    assert.equal(visibleNodeIds(g.nodes, "  ").size, g.nodes.length);
    assert.deepEqual([...visibleNodeIds(g.nodes, "ENTRY ONE")], ["ent:e1"]);
    assert.ok(visibleNodeIds(g.nodes, "acme").has("ent:s1"));
    assert.ok(visibleNodeIds(g.nodes, "in_build").has("work:w1"));
    assert.ok(visibleNodeIds(g.nodes, "how it fits").has("sec:arch"));
    assert.ok(visibleNodeIds(g.nodes, "e1").has("ent:e1"), "ids match too");
    assert.equal(visibleNodeIds(g.nodes, "zzz").size, 0);
  });
  it("isNodeVisible tolerates absent fields", () => {
    assert.equal(isNodeVisible({ id: "x:1", label: "L" } as KbGraphNode, "l"), true);
    assert.equal(isNodeVisible({ id: "x:1", label: "L" } as KbGraphNode, "nope"), false);
  });
});

describe("searchNodes (ranked graph search)", () => {
  const n = (o: Partial<KbGraphNode> & Pick<KbGraphNode, "id" | "kind" | "label">): KbGraphNode => ({ depth: 2, ...o }) as KbGraphNode;
  const nodes = [
    n({ id: "ent:a", kind: "entry", label: "KB sweep reads the graph cache", domain: "wolfpack" }),
    n({ id: "ent:c", kind: "entry", label: "Reading list", summary: "mentions graph cache invalidation", domain: "wolfpack" }),
    n({ id: "work:Tz00005", kind: "work", label: "Graph cache: ETag", domain: "wolfpack", stage: "in_build", workKind: "task", assignee: "howler" }),
  ];

  it("requires every word in any order and ranks title matches above other fields, prefix first", () => {
    assert.deepEqual(
      searchNodes(nodes, "graph cache").map((h) => h.node.id),
      ["work:Tz00005", "ent:a", "ent:c"],
    );
    assert.deepEqual(
      searchNodes(nodes, "cache GRAPH").map((h) => h.node.id),
      ["work:Tz00005", "ent:a", "ent:c"],
    );
    assert.equal(searchNodes(nodes, "graph cache zzz").length, 0);
  });

  it("finds work by its full work-<domain>-<id> and by stage or assignee", () => {
    assert.equal(workFullId(nodes[2]!), "work-wolfpack-Tz00005");
    assert.equal(workFullId(nodes[0]!), null);
    // a node whose raw id is already the full id (archived fetch) is not prefixed twice
    assert.equal(workFullId(n({ id: "work:work-wolfpack-3PFPTab", kind: "work", label: "x", domain: "wolfpack" })), "work-wolfpack-3PFPTab");
    assert.deepEqual(
      searchNodes([n({ id: "work:work-wolfpack-3PFPTab", kind: "work", label: "Reassign", domain: "wolfpack" })], "work-wolfpack-3pfptab").length,
      1,
    );
    assert.deepEqual(
      searchNodes(nodes, "work-wolfpack-tz00005").map((h) => h.node.id),
      ["work:Tz00005"],
    );
    assert.deepEqual(
      searchNodes(nodes, "in_build howler").map((h) => h.node.id),
      ["work:Tz00005"],
    );
  });

  it("an empty query has no hits", () => {
    assert.deepEqual(searchNodes(nodes, "   "), []);
  });
});

describe("describeNode (the detail cards)", () => {
  const g = fixture();

  it("unknown id → null", () => assert.equal(describeNode(g, "ent:nope"), null));

  it("entry: title, summary, domain, section, maturity, + open", () => {
    const c = describeNode(g, "ent:e1")!;
    assert.equal(c.title, "Entry one");
    assert.equal(c.summary, "First");
    assert.deepEqual(c.domain, { name: "wolfpack", label: "Wolfpack" });
    assert.deepEqual(c.section, { id: "sec:arch", label: "Architecture" });
    assert.equal(c.maturity, "stable");
    assert.equal(c.entryKind, "decision");
    assert.equal(c.openHref, "/kb/entry/e1");
    assert.equal(c.focusIds, undefined);
  });

  it("work: stage, parent, dependencies + open", () => {
    const c = describeNode(g, "work:w2")!;
    assert.equal(c.stage, "plan");
    assert.equal(c.workKind, "task");
    assert.equal(c.assignee, "howler");
    assert.deepEqual(c.parent, { id: "work:w1", label: "Feature", kind: "work" });
    assert.deepEqual(
      c.dependencies.map((d) => d.id),
      ["work:w3"],
    );
    assert.equal(c.openHref, "/kb/work/w2");
    const root = describeNode(g, "work:w1")!;
    assert.equal(root.parent, null);
    assert.deepEqual(root.dependencies, []);
  });

  it("section: summary + the ids to focus (itself, its entries, subsections and theirs)", () => {
    const c = describeNode(g, "sec:arch")!;
    assert.equal(c.summary, "How it fits");
    assert.deepEqual(c.focusIds!.sort(), ["ent:e1", "ent:e2", "sec:arch", "sec:arch-sub"]);
    assert.equal(c.openHref, undefined);
    assert.deepEqual(describeNode(g, "sec:arch-sub")!.focusIds!.sort(), ["ent:e2", "sec:arch-sub"]);
  });

  it("den topic: minimal (wolf, promotable, summary)", () => {
    const c = describeNode(g, "den:alpha:t1")!;
    assert.equal(c.wolf, "alpha");
    assert.equal(c.promotable, false);
    assert.equal(c.summary, "private");
    assert.equal(c.openHref, undefined);
  });

  it("domain: counts of what it holds", () => {
    const c = describeNode(g, "dom:wolfpack")!;
    assert.equal(c.counts!.section, 2);
    assert.equal(c.counts!.entry, 3);
    assert.equal(c.counts!.work, 3);
  });

  it("ids are percent-encoded in hrefs", () => {
    const odd: KbGraph = { ...fixture(), nodes: [node({ id: "ent:a/b c", kind: "entry", domain: "d" })], edges: [] };
    assert.equal(describeNode(odd, "ent:a/b c")!.openHref, "/kb/entry/a%2Fb%20c");
  });
});

describe("parseFocusParam", () => {
  it("accepts well-formed node ids from a string or URLSearchParams", () => {
    assert.equal(parseFocusParam("?focus=ent%3Aabc"), "ent:abc");
    assert.equal(parseFocusParam("focus=work:work-wolfpack-X1"), "work:work-wolfpack-X1");
    assert.equal(parseFocusParam(new URLSearchParams({ focus: "den:alpha:t1" })), "den:alpha:t1");
    assert.equal(parseFocusParam(new URLSearchParams({ focus: "dom:wolfpack" })), "dom:wolfpack");
    assert.equal(parseFocusParam(new URLSearchParams({ focus: "sec:arch" })), "sec:arch");
  });
  it("rejects anything else", () => {
    for (const bad of ["", "?", "?focus=", "?focus=abc", "?focus=ent:", "?focus=evil:1", "?other=ent:1"]) {
      assert.equal(parseFocusParam(bad), null, bad);
    }
    assert.equal(parseFocusParam(null), null);
    assert.equal(parseFocusParam(undefined), null);
    assert.equal(parseFocusParam(`?focus=ent:${"x".repeat(600)}`), null);
  });
});

describe("focusRemedy", () => {
  it("a target outside the ticked domains asks to show all domains", () => {
    assert.deepEqual(focusRemedy("ent:x", { domains: ["wolfpack"] }, "acme"), { allDomains: true });
    assert.deepEqual(focusRemedy("ent:x", { domains: ["wolfpack"] }), { allDomains: true });
  });
  it("nothing to widen → null; archived work and den topics have no remedy (always hidden)", () => {
    assert.equal(focusRemedy("ent:x", { domains: null }), null);
    assert.equal(focusRemedy("ent:x", { domains: ["wolfpack"] }, "wolfpack"), null);
    assert.equal(focusRemedy("work:x", { domains: null }), null);
    assert.equal(focusRemedy("den:alpha:t", { domains: null }), null);
  });
});

describe("focusStep (the /?focus= flow)", () => {
  const g = fixture();
  const view = { domains: ["acme"] as string[] | null };
  const base = { focusId: "ent:zz", graph: g, settled: true, view, targetDomain: "wolfpack" };

  it("no param → idle", () => assert.deepEqual(focusStep({ ...base, focusId: null }), { kind: "idle" }));

  it("waits while the graph on screen belongs to an older query", () => {
    assert.deepEqual(focusStep({ ...base, settled: false }), { kind: "wait" });
    assert.deepEqual(focusStep({ ...base, graph: null }), { kind: "wait" });
  });

  it("present → focus", () => {
    assert.deepEqual(focusStep({ ...base, focusId: "ent:e1" }), { kind: "focus" });
  });

  it("absent with its domain unticked → widen once, then (all domains) → missing", () => {
    assert.deepEqual(focusStep(base), { kind: "widen", remedy: { allDomains: true } });
    assert.deepEqual(focusStep({ ...base, view: { domains: null } }), { kind: "missing" });
  });

  it("an archived work item is missing, not widened", () => {
    assert.deepEqual(focusStep({ ...base, focusId: "work:w9", view: { domains: null } }), { kind: "missing" });
  });
});

describe("factory sub-halo", () => {
  it("factoryShade keeps the hue and lowers lightness", () => {
    for (const hex of [domainHue("wolfpack"), domainHue("acme"), "#abcdef"]) {
      const a = hexToHsl(hex);
      const b = hexToHsl(factoryShade(hex));
      assert.ok(a.l - b.l > 0.2 || b.l <= 0.12 + 1e-6, `${hex}: ${a.l} -> ${b.l}`);
      assert.ok(Math.abs(a.h - b.h) < 3 || Math.abs(a.h - b.h) > 357, `${hex} hue`);
    }
  });

  it("kbShade keeps the hue and raises lightness, so KB and work regions differ by more than 0.3", () => {
    for (const hex of [domainHue("wolfpack"), domainHue("acme"), "#abcdef"]) {
      const a = hexToHsl(hex);
      const k = hexToHsl(kbShade(hex));
      const f = hexToHsl(factoryShade(hex));
      assert.ok(k.l >= a.l, `${hex}: kb ${k.l} < ${a.l}`);
      assert.ok(k.l - f.l > 0.3, `${hex}: kb ${k.l} vs work ${f.l}`);
      assert.ok(Math.abs(a.h - k.h) < 3 || Math.abs(a.h - k.h) > 357, `${hex} hue`);
    }
  });

  it("members are fac:<domain> and its work descendants only", () => {
    const g = fixture();
    g.nodes.push(node({ id: "work:w4", kind: "work", label: "Other", domain: "wolfpack" }));
    g.edges.push({ source: "work:w1", target: "work:w3", kind: "hierarchy" });
    const cs = factoryClusters(g);
    assert.deepEqual(
      cs.map((c) => c.id),
      ["fac:wolfpack"],
    );
    assert.deepEqual([...cs[0]!.members].sort(), ["fac:wolfpack", "work:w1", "work:w2", "work:w3"]);
    assert.equal(cs[0]!.color, factoryShade(domainHue("wolfpack")));
    assert.deepEqual(
      toCanvasData(g, { groupBy: "domain" }).subClusters.map((c) => c.id),
      ["fac:wolfpack"],
    );
  });
});

describe("filterWorkLayer (the Board switch)", () => {
  it("with work off drops every work node and every edge touching one, keeping the rest", () => {
    const g = fixture();
    const out = filterWorkLayer(g, { work: false });
    assert.equal(
      out.nodes.some((n) => n.kind === "work"),
      false,
    );
    assert.equal(out.nodes.length, g.nodes.filter((n) => n.kind !== "work").length);
    assert.equal(
      out.edges.some((e) => e.source.startsWith("work:") || e.target.startsWith("work:")),
      false,
    );
    assert.ok(out.edges.some((e) => e.source === "dom:wolfpack" && e.target === "fac:wolfpack"));
    assert.ok(out.nodes.some((n) => n.id === "ent:e1"));
  });

  it("with work on returns the graph untouched", () => {
    const g = fixture();
    assert.equal(filterWorkLayer(g, { work: true }), g);
  });
});

describe("filterDomain (the Domains checklist)", () => {
  it("keeps everything for null", () => {
    const g = fixture();
    assert.equal(filterDomain(g, null), g);
  });
  it("keeps one domain's nodes and domainless den topics, and drops edges to dropped nodes", () => {
    const out = filterDomain(fixture(), ["acme"]);
    assert.deepEqual(out.nodes.map((n) => n.id).sort(), ["dom:acme", "den:alpha:t1", "den:alpha:t2", "ent:s1"].sort());
    assert.deepEqual(out.edges, []);
    const wp = filterDomain(fixture(), ["wolfpack"]);
    assert.ok(wp.nodes.some((n) => n.id === "fac:wolfpack") && !wp.nodes.some((n) => n.id === "ent:s1"));
    assert.ok(wp.edges.every((e) => e.source !== "dom:acme" && e.target !== "ent:s1"));
  });
  it("keeps several ticked domains together", () => {
    const out = filterDomain(fixture(), ["acme", "wolfpack"]);
    assert.ok(out.nodes.some((n) => n.id === "ent:s1") && out.nodes.some((n) => n.id === "fac:wolfpack"));
  });
});

describe("filterWorkspaces (the Workspaces switch)", () => {
  const g = {
    nodes: [
      { id: "ent:a", kind: "entry" },
      { id: "ws:acme", kind: "workspace" },
      { id: "facs:acme", kind: "factory" },
      { id: "br:acme:x", kind: "work" },
    ],
    edges: [
      { source: "ent:a", target: "facs:acme" },
      { source: "ent:a", target: "ent:a" },
    ],
  } as unknown as Parameters<typeof filterWorkspaces>[0];
  it("off drops workspace, facs:, br: nodes and their edges", () => {
    const out = filterWorkspaces(g, { workspaces: false });
    assert.deepEqual(
      out.nodes.map((n) => n.id),
      ["ent:a"],
    );
    assert.equal(out.edges.length, 1);
  });
  it("on returns the graph untouched", () => assert.equal(filterWorkspaces(g, { workspaces: true }), g));
});

describe("Work items and Workspaces both off (the empty Factory)", () => {
  const g = {
    nodes: [
      { id: "fac:acme", kind: "factory" },
      { id: "work:w1", kind: "work" },
      { id: "ent:a", kind: "entry" },
    ],
    edges: [
      { source: "fac:acme", target: "work:w1" },
      { source: "ent:a", target: "ent:a" },
    ],
  } as unknown as Parameters<typeof filterEmptyFactory>[0];
  it("drops fac: and its edges only when both are off", () => {
    const out = filterEmptyFactory(g, { work: false, workspaces: false });
    assert.deepEqual(
      out.nodes.map((n) => n.id),
      ["work:w1", "ent:a"],
    );
    assert.equal(out.edges.length, 1);
    assert.equal(filterEmptyFactory(g, { work: true, workspaces: false }), g);
    assert.equal(filterEmptyFactory(g, { work: false, workspaces: true }), g);
    assert.equal(filterEmptyFactory(g, { work: true, workspaces: true }), g);
  });
  it("work off leaves no facw: Work Items node on the canvas, work on keeps it", () => {
    const fg = fixture();
    assert.equal(
      toCanvasData(fg, { groupBy: "domain", work: false }).nodes.some((n) => n.id === "facw:wolfpack"),
      false,
    );
    assert.equal(
      toCanvasData(fg, { groupBy: "domain" }).nodes.some((n) => n.id === "facw:wolfpack"),
      true,
    );
  });
});

describe("filterDenTopics (the Topic nodes switch)", () => {
  const g = {
    nodes: [
      { id: "d", kind: "domain" },
      { id: "den:1", kind: "den-topic" },
    ],
    edges: [{ source: "d", target: "den:1" }],
  } as unknown as Parameters<typeof filterDenTopics>[0];
  it("drops den-topic nodes and their edges when off, keeps all when on", () => {
    const out = filterDenTopics(g, { topics: false });
    assert.deepEqual(
      out.nodes.map((n) => n.id),
      ["d"],
    );
    assert.equal(out.edges.length, 0);
    assert.equal(filterDenTopics(g, { topics: true }), g);
  });
});
