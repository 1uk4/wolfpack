/**
 * The graph's side pane (GR-10): width bounds and the stored width, what the pane shows of a work record, the lazy-fetch cache, the service
 * reads behind the pane, and the pane's own render (facts at once; private view hides the text).
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PaneCache, clampPaneWidth, paneWork, parsePaneWidth, stripComments } from "./graph-pane.ts";
import { queries } from "../service.ts";
import { GraphPane } from "../views/graph-pane.tsx";
import type { NodeCard } from "./kb-graph-model.ts";

describe("pane width", () => {
  it("clamps to 280-720, caps at 70% of the viewport, and reads a bad stored value as the default", () => {
    assert.equal(clampPaneWidth(100), 280);
    assert.equal(clampPaneWidth(900), 720);
    assert.equal(clampPaneWidth(900, 800), 560);
    assert.equal(clampPaneWidth(Number.NaN), 380);
    assert.equal(parsePaneWidth("500"), 500);
    assert.equal(parsePaneWidth("junk"), 380);
    assert.equal(parsePaneWidth(null), 380);
  });
});

describe("paneWork", () => {
  it("shows a feature's Record without source comments, the newest ten log lines newest first, and its tasks", () => {
    const log = Array.from({ length: 12 }, (_, i) => `l${i}`);
    const w = paneWork({
      id: "a",
      title: "A",
      kind: "feature",
      stage: "in_build",
      plan: "the plan",
      record: "keep<!-- marker -->\n\n\n\nthis",
      log,
      successCriteria: " done ",
      children: [{ id: "t1", title: "T", stage: "done", kind: "task" }],
      childrenTruncated: true,
    } as never);
    assert.equal(w.record, "keep\n\nthis");
    assert.deepEqual(w.log, ["l11", "l10", "l9", "l8", "l7", "l6", "l5", "l4", "l3", "l2"]);
    assert.deepEqual(w.tasks, [{ id: "t1", title: "T", stage: "done" }]);
    assert.equal(w.successCriteria, "done");
    assert.equal(w.truncated, true);
  });

  it("a task shows no Record and no task list", () => {
    const w = paneWork({
      id: "a",
      title: "A",
      kind: "task",
      stage: "done",
      plan: "p",
      record: "r",
      children: [{ id: "x", title: "X", stage: "done" }],
    } as never);
    assert.equal(w.record, "");
    assert.deepEqual(w.tasks, []);
    assert.equal(stripComments("a<!-- x -->b"), "ab");
  });
});

describe("PaneCache", () => {
  it("forgets an answer after its time, and the oldest beyond the size", () => {
    let t = 0;
    const c = new PaneCache<number>(2, 100, () => t);
    c.set("a", 1);
    c.set("b", 2);
    c.set("c", 3);
    assert.equal(c.get("a"), undefined);
    assert.equal(c.get("b"), 2);
    t = 101;
    assert.equal(c.get("b"), undefined);
  });
});

describe("pane reads", () => {
  it("a work record is read by its id, and an entry by its id", async () => {
    const seen: unknown[] = [];
    const api = {
      work: {
        getRecord: async (a: unknown) => {
          seen.push(a);
          return { id: "w" };
        },
      },
      kb: {
        getEntry: async (a: unknown) => {
          seen.push(a);
          return { id: "e" };
        },
      },
    };
    const ctx = { signal: new AbortController().signal };
    await queries.record(api as never, "work-wolfpack-AAA").queryFn(ctx);
    await queries.entry(api as never, "e1").queryFn(ctx);
    assert.deepEqual(seen, [{ path: { id: "work-wolfpack-AAA" } }, { path: { id: "e1" } }]);
  });
});

const card = (over: Partial<NodeCard>): NodeCard => ({
  id: "dom:wolfpack",
  kind: "domain",
  title: "Wolfpack",
  parent: null,
  dependencies: [],
  counts: { entry: 7 },
  ...over,
});
const html = (over: Partial<Parameters<typeof GraphPane>[0]> = {}) =>
  renderToStaticMarkup(<GraphPane card={card({})} onClose={() => {}} onFocus={() => {}} onSelectNode={() => {}} onOpen={() => {}} {...over} />);

describe("graph-pane", () => {
  it("shows the node's facts at once with a close button and a resize handle", () => {
    const out = html();
    assert.ok(out.includes("Wolfpack") && out.includes("Domain") && out.includes(">7<"));
    assert.ok(out.includes('aria-label="Close"') && out.includes('aria-label="Resize pane"'));
  });

  it("private view hides the title and says so", () => {
    const out = html({ privateView: true });
    assert.ok(!out.includes("Wolfpack"));
    assert.ok(out.includes("Hidden in private view."));
  });
});
