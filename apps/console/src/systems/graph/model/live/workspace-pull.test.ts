import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LIVE_TUNING } from "./live-tuning.ts";
import { branchGoals, easeOffset, matchBranch, matchWorking, treeDisplacements, type WsTreeRef } from "./workspace-pull.ts";

const T = { ...LIVE_TUNING, wsPull: 0.5, wsEaseSec: 1 };
const rows = [
  { branch: "feat/aB3dEf9-login", thread: null },
  { branch: "feat/aB3dEf9-login--lint-1a2b", thread: null },
  { branch: "fix/Zz9Yy8x-crash", thread: "host-a/feature-work-acme-Qq1Ww2e" },
];
const tree: WsTreeRef = {
  id: "ws:acme",
  members: ["facs:acme", "br:ws:acme:feat/aB3dEf9-login", "br:ws:acme:feat/aB3dEf9-login--lint-1a2b", "br:ws:acme:fix/Zz9Yy8x-crash"],
  branches: [
    { node: "br:ws:acme:feat/aB3dEf9-login", branch: "feat/aB3dEf9-login", parent: "facs:acme", thread: null },
    { node: "br:ws:acme:feat/aB3dEf9-login--lint-1a2b", branch: "feat/aB3dEf9-login--lint-1a2b", parent: "br:ws:acme:feat/aB3dEf9-login", thread: null },
    { node: "br:ws:acme:fix/Zz9Yy8x-crash", branch: "fix/Zz9Yy8x-crash", parent: "facs:acme", thread: "host-a/feature-work-acme-Qq1Ww2e" },
  ],
};

describe("matching a working thread to its branch (old hub: no workspace field)", () => {
  it("prefers the branch row's thread field", () => {
    assert.equal(matchBranch({ id: "host-a/feature-work-acme-Qq1Ww2e" }, rows), "fix/Zz9Yy8x-crash");
  });
  it("falls back to the work id in the branch name, from the work item or the thread id", () => {
    assert.equal(matchBranch({ id: "t", workItem: "work-acme-aB3dEf9" }, rows), "feat/aB3dEf9-login");
    assert.equal(matchBranch({ id: "host-a/feature-work-acme-aB3dEf9" }, rows), "feat/aB3dEf9-login");
    assert.equal(matchBranch({ id: "host-a/feature-work-acme-nope123" }, rows), null);
  });
  it("maps a subagent to its --name- branch, else to its parent's branch", () => {
    const parent = "host-a/feature-work-acme-aB3dEf9";
    assert.equal(matchBranch({ id: "s", subagent: "lint", parentThreadId: parent }, rows), "feat/aB3dEf9-login--lint-1a2b");
    assert.equal(matchBranch({ id: "s", subagent: "docs", parentThreadId: parent }, rows), "feat/aB3dEf9-login");
    assert.equal(matchBranch({ id: "s", subagent: "docs" }, rows), null);
  });
  it("never matches a work id inside a longer id", () => {
    const r = [
      { branch: "feat/abcd-x", thread: null },
      { branch: "feat/abc", thread: null },
    ];
    assert.equal(matchBranch({ id: "t", workItem: "work-acme-abc" }, r), "feat/abc");
    assert.equal(matchBranch({ id: "t", workItem: "work-acme-abc" }, [r[0]!]), null);
  });
  it("prefers the thread row, then an unmerged branch over a merged one", () => {
    const r = [
      { branch: "feat/Mm1-old", thread: null, merged: true },
      { branch: "feat/Mm1-new", thread: null, merged: false },
      { branch: "feat/Other-1", thread: "host-a/feature-work-acme-Mm1", merged: true },
    ];
    assert.equal(matchBranch({ id: "host-a/feature-work-acme-Mm1" }, r), "feat/Other-1");
    assert.equal(matchBranch({ id: "t", workItem: "work-acme-Mm1" }, r), "feat/Mm1-new");
  });
  it("finds a subagent by its own --name- branch when the parent has no branch or no id", () => {
    const r = [
      { branch: "feat/aB3dEf9-login--lint-1a2b", thread: null },
      { branch: "feat/Zz9-x--lint-3c4d", thread: null },
    ];
    assert.equal(matchBranch({ id: "s", subagent: "lint", workItem: "work-acme-aB3dEf9", parentThreadId: "gone" }, r), "feat/aB3dEf9-login--lint-1a2b");
    assert.equal(matchBranch({ id: "s", subagent: "lint", workItem: "work-acme-aB3dEf9" }, r), "feat/aB3dEf9-login--lint-1a2b");
    assert.equal(matchBranch({ id: "s", subagent: "lint" }, r), null); // two candidates, no work id: no guess
    assert.equal(matchBranch({ id: "s", subagent: "lint", workItem: "work-acme-nope" }, r), null);
  });
  it("searches only the named workspace, every tree when none is named", () => {
    const w = { key: "k", id: "host-a/feature-work-acme-aB3dEf9", pos: { x: 0, y: 0 } };
    assert.equal(matchWorking([tree], [w]).length, 1);
    assert.equal(matchWorking([tree], [{ ...w, ws: "beta" }]).length, 0);
    assert.equal(matchWorking([tree], [{ ...w, id: "host-a/feature-work-acme-nope123" }]).length, 0);
  });
});

describe("branch pull", () => {
  const at: Record<string, { x: number; y: number }> = {
    "facs:acme": { x: 0, y: 0 },
    "br:ws:acme:feat/aB3dEf9-login": { x: 100, y: 0 },
    "br:ws:acme:feat/aB3dEf9-login--lint-1a2b": { x: 200, y: 0 },
    "br:ws:acme:fix/Zz9Yy8x-crash": { x: -100, y: 0 },
  };
  const rest = (n: string) => at[n] ?? null;
  it("pulls the branch halfway to the thread; no motion or no match leaves it", () => {
    const m = [{ key: "k", node: "br:ws:acme:feat/aB3dEf9-login", ws: "acme", pos: { x: 100, y: 200 } }];
    assert.deepEqual(branchGoals(m, rest, T, false).get("br:ws:acme:feat/aB3dEf9-login"), { x: 0, y: 100 });
    assert.equal(branchGoals(m, rest, T, true).size, 0);
    assert.equal(branchGoals([], rest, T, false).size, 0);
  });
  it("moves the subtree with its root and floats the Workspace node between its subtrees", () => {
    const d = treeDisplacements(tree, new Map([["br:ws:acme:feat/aB3dEf9-login", { x: 0, y: 90 }]]), rest);
    assert.deepEqual(d.get("br:ws:acme:feat/aB3dEf9-login--lint-1a2b"), { x: 0, y: 90 });
    // Its idle child rides with it; the Workspace node floats halfway to it and carries the idle sibling branch.
    assert.deepEqual(d.get("br:ws:acme:feat/aB3dEf9-login"), { x: 0, y: 90 });
    assert.deepEqual(d.get("facs:acme"), { x: 50, y: 45 });
    assert.deepEqual(d.get("br:ws:acme:fix/Zz9Yy8x-crash"), { x: 50, y: 45 });
    assert.equal(treeDisplacements(tree, new Map(), rest).size, 0);
  });
  it("floats every parent branch at the balance point of itself and its children, from their final positions", () => {
    const P = "br:ws:t:p",
      A = "br:ws:t:a",
      B = "br:ws:t:b";
    const pos: Record<string, { x: number; y: number }> = {
      "facs:t": { x: 0, y: 200 },
      [P]: { x: 0, y: 200 },
      [A]: { x: 100, y: 200 },
      [B]: { x: -100, y: 200 },
    };
    const r = (n: string) => pos[n] ?? null;
    const nested: WsTreeRef = {
      id: "ws:t",
      members: ["facs:t", P, A, B],
      branches: [
        { node: P, branch: "feat/p", parent: "facs:t", thread: null },
        { node: A, branch: "feat/p--a-1", parent: P, thread: null },
        { node: B, branch: "feat/p--b-2", parent: P, thread: null },
      ],
    };
    // A pulled: its parent floats halfway to it and carries the idle sibling; the Workspace node floats halfway to the parent's final spot.
    const d = treeDisplacements(nested, new Map([[A, { x: 0, y: 90 }]]), r);
    assert.deepEqual(d.get(A), { x: 0, y: 90 });
    assert.deepEqual(d.get(P), { x: 50, y: 45 });
    assert.deepEqual(d.get(B), { x: 50, y: 45 });
    assert.deepEqual(d.get("facs:t"), { x: 25, y: 22.5 });
    // P pulled: its children ride along with it.
    const e = treeDisplacements(nested, new Map([[P, { x: 0, y: 90 }]]), r);
    assert.deepEqual(
      [e.get(P), e.get(A), e.get(B)],
      [
        { x: 0, y: 90 },
        { x: 0, y: 90 },
        { x: 0, y: 90 },
      ],
    );
    assert.deepEqual(e.get("facs:t"), { x: 0, y: 45 });
    assert.equal(treeDisplacements(nested, new Map(), r).size, 0);
  });
  it("moves the Workspace node halfway to its one active child and carries its idle children by the same displacement", () => {
    const F = "facs:w",
      K = ["br:ws:w:a", "br:ws:w:b", "br:ws:w:c", "br:ws:w:d"];
    const pos: Record<string, { x: number; y: number }> = {
      [F]: { x: 0, y: 0 },
      [K[0]!]: { x: 10, y: 0 },
      [K[1]!]: { x: -10, y: 0 },
      [K[2]!]: { x: 0, y: 10 },
      [K[3]!]: { x: 0, y: -10 },
    };
    const star: WsTreeRef = { id: "ws:w", members: [F, ...K], branches: K.map((n, i) => ({ node: n, branch: `feat/${i}`, parent: F, thread: null })) };
    const d = treeDisplacements(star, new Map([[K[3]!, { x: 100, y: 0 }]]), (n) => pos[n] ?? null);
    assert.deepEqual(d.get(K[3]!), { x: 100, y: 0 });
    assert.deepEqual(d.get(F), { x: 50, y: -5 });
    for (const k of K.slice(0, 3)) assert.deepEqual(d.get(k), d.get(F));
  });
  it("draws a node held by the pointer at its rest spot, whatever the pull says", () => {
    const F = "facs:h",
      A = "br:ws:h:a";
    const pos: Record<string, { x: number; y: number }> = { [F]: { x: 0, y: 0 }, [A]: { x: 100, y: 0 } };
    const t: WsTreeRef = { id: "ws:h", members: [F, A], branches: [{ node: A, branch: "feat/a", parent: F, thread: null }] };
    const off = new Map([[A, { x: 0, y: 80 }]]);
    assert.deepEqual(treeDisplacements(t, off, (n) => pos[n] ?? null).get(F), { x: 50, y: 40 });
    const held = treeDisplacements(t, off, (n) => pos[n] ?? null, new Set([F]));
    assert.equal(held.has(F), false);
    assert.deepEqual(held.get(A), { x: 0, y: 80 });
  });
  it("eases to the goal and back to zero", () => {
    let o = { x: 0, y: 0 };
    for (let i = 0; i < 300; i++) o = easeOffset(o, { x: 50, y: 0 }, 0.016, T);
    assert.ok(Math.abs(o.x - 50) < 0.5 && o.y === 0);
    for (let i = 0; i < 300; i++) o = easeOffset(o, { x: 0, y: 0 }, 0.016, T);
    assert.ok(Math.abs(o.x) < 0.5);
  });
});

describe("matching a working thread by its own checkout", () => {
  const r = [
    { branch: "home/console-next", thread: "someone-else", path: "/w/home" },
    { branch: "fix/ci147-console-tests", thread: null, path: "/w/ci" },
    { branch: "wolf/1uk4", thread: null, path: "/w/wolf" },
  ];
  it("matches the home thread on its branch although the row names another thread", () => {
    assert.equal(matchBranch({ id: "home-t", branch: "home/console-next" }, r), "home/console-next");
  });
  it("matches a sub-agent with no work id by its branch", () => {
    assert.equal(matchBranch({ id: "s", subagent: "fixer", branch: "fix/ci147-console-tests" }, r), "fix/ci147-console-tests");
  });
  it("matches a sub-agent with only a worktree path", () => {
    assert.equal(matchBranch({ id: "s", subagent: "x", path: "/w/wolf" }, r), "wolf/1uk4");
  });
  it("produces the agent-to-branch link, home row included", () => {
    const t: WsTreeRef = {
      id: "ws:acme",
      members: ["facs:acme", "br:a"],
      branches: [{ node: "br:a", branch: "fix/ci147-console-tests", parent: "facs:acme", thread: null, path: "/w/ci" }],
      home: { node: "facs:acme", branch: "home/console-next", path: "/w/home" },
    };
    const m = matchWorking(
      [t],
      [
        { key: "k1", id: "h", branch: "home/console-next", pos: { x: 1, y: 2 } },
        { key: "k2", id: "s", subagent: "z", path: "/w/ci", pos: { x: 3, y: 4 } },
      ],
    );
    assert.deepEqual(
      m.map((x) => [x.key, x.node]),
      [
        ["k1", "facs:acme"],
        ["k2", "br:a"],
      ],
    );
  });
});
