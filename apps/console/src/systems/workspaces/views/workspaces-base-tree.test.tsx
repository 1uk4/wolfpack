/** Seam: the Workspaces page in base scope over an old-backend tree (worktrees listed as repos, branch tree in `tree`). */
import { mountView, tick, unmountView } from "../../../testing/mount-view.tsx";
import React from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { WorkspacesPage } from "./index.tsx";

afterEach(unmountView);

const st = { files: 9, lines: 900, testLines: 90 };
const oldTree = {
  kind: "workspace",
  path: "/srv/proj",
  stats: { files: 0, lines: 0, testLines: 0 },
  children: [
    {
      kind: "base",
      branch: "wolf/main",
      path: "/srv/proj/main-checkout",
      stats: st,
      health: { dirty: true },
      children: [
        {
          kind: "worktree",
          branch: "feat/side",
          path: "/srv/proj/feat-side",
          stats: st,
          health: { unmerged: true, live: true },
          children: [{ kind: "branch", branch: "feat/old", path: "/x", health: { unknown: true }, children: [] }],
        },
      ],
    },
    { kind: "worktree", branch: "feat/side", path: "/srv/proj/feat-side", stats: st, health: { dirty: true }, children: [] },
  ],
};
const inst = {
  id: "i1",
  workspace: "proj",
  host: "box",
  wolf: "wolfa",
  path: "/srv/proj",
  seenAt: "2026-01-01T00:00:00Z",
  presence: "online",
  repos: [
    { name: "main-checkout", rel: "main-checkout", kind: "git" },
    { name: "feat-side", rel: "feat-side", kind: "git" },
  ],
};

describe("workspaces base scope", () => {
  it("shows only the repo's own folders and files, no worktree, branch, flag or root row, and no Repo select for one real repo", async () => {
    const listed: string[] = [];
    const api = {
      registry: { instances: async () => ({ instances: [inst] }) },
      threads: { list: async () => ({ items: [] }) },
      workspaceApi: {
        changes: async () => ({ sets: [] }),
        tree: async () => oldTree,
        events: async function* () {
          /* none */
        },
        listing: async (a: { query: { root: string } }) => {
          listed.push(a.query.root);
          return {
            dirs: [
              { path: "apps", files: 4, lines: 400, testLines: 40 },
              { path: "docs", files: 1, lines: 10, testLines: 0 },
            ],
            files: [{ path: "README.md", lines: 5, testLines: 0 }],
          };
        },
      },
    };
    const m = await mountView(<WorkspacesPage />, { hash: "#/workspaces?instance=i1", api });
    await tick(400);
    const tree = m.host.querySelector('ul[aria-label="Directory tree"]') ?? assert.fail("no tree");
    const names = [...tree.querySelectorAll("li li")].map((li) => (li.querySelector(".truncate")?.textContent ?? "").trim());
    assert.deepEqual(names, ["apps", "docs", "README.md"]);
    const t = tree.textContent ?? "";
    for (const bad of ["feat", "proj", "main-checkout", "wolf/", "dirty", "unmerged", "live", "unknown"]) assert.ok(!t.includes(bad), `tree shows ${bad}`);
    assert.equal(m.host.querySelector('select[aria-label="Repo"]'), null);
    assert.deepEqual([...new Set(listed)], ["/srv/proj/main-checkout"]);
    assert.match(m.host.querySelector('[data-testid="ws-stats"]')?.textContent ?? "", /\/srv\/proj\/main-checkout.*9 files · 900 lines · test 10%/);
  });
});
