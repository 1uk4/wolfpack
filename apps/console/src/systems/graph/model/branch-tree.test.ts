import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { branchClickTarget, branchTreeNodes } from "./branch-tree.ts";

const row = (name: string, kind: "home" | "feature" | "task", parent: string | null, ahead = 0, behind = 0, merged = false, extra: object = {}) => ({
  name,
  kind,
  parent,
  path: null,
  ahead,
  behind,
  merged,
  tip: "abc1234",
  ...extra,
});

describe("branchTreeNodes", () => {
  const rows = [
    row("main", "home", null),
    row("feat/A1-x", "feature", "main", 3, 1, false, { thread: "t1", workId: "work-acme-A1" }),
    row("feat/A1-x--w-abcdef", "task", "feat/A1-x", 1, 0),
    row("feat/B2-y", "feature", "main", 0, 2, true, { workId: "work-acme-B2" }),
  ];
  const out = branchTreeNodes("ws:acme", rows, (id) => id !== "work:work-acme-B2");

  it("hangs home off the workspace node, features off home and a task off its feature", () => {
    const parents = out.edges.filter((e) => e.kind === "child-of").map((e) => `${e.from}>${e.to}`);
    assert.deepEqual(parents, [
      "br:ws:acme:main>ws:acme",
      "br:ws:acme:feat/A1-x>br:ws:acme:main",
      "br:ws:acme:feat/A1-x--w-abcdef>br:ws:acme:feat/A1-x",
      "br:ws:acme:feat/B2-y>br:ws:acme:main",
    ]);
  });

  it("labels and states each branch, merged winning over behind", () => {
    assert.deepEqual(
      out.nodes.map((n) => [n.label, n.status]),
      [
        ["main", "even"],
        ["feat/A1-x +3/-1", "ahead+behind"],
        ["feat/A1-x--w-abcdef +1", "ahead"],
        ["feat/B2-y -2", "merged"],
      ],
    );
  });

  it("binds a branch to its thread and work item only when they are on the map", () => {
    const bound = out.edges.filter((e) => e.kind === "bound-to").map((e) => `${e.from}>${e.to}`);
    assert.deepEqual(bound, ["br:ws:acme:feat/A1-x>thr:t1", "br:ws:acme:feat/A1-x>work:work-acme-A1"]);
  });

  it("opens the thread on click, else the work item, else nothing", () => {
    assert.deepEqual(branchClickTarget(out.nodes[1]!), { thread: "t1" });
    assert.deepEqual(branchClickTarget(out.nodes[3]!), { work: "work-acme-B2" });
    assert.equal(branchClickTarget(out.nodes[0]!), null);
  });
});
