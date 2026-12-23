/** Seam: Wolf → Workspace → Thread selection rules (pure), the workspace-rooted tree, and the dropdown row. */
import { mountView, tick, unmountView } from "../../../testing/mount-view.tsx";
import React from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { pickDefaultInstance, threadsInWorkspace, showWorkspacePicker } from "../selection.ts";
import { toBranchNode, buildScope } from "../scope/model.ts";
import { BranchHealth } from "./branch-health.tsx";
import { InstanceSelect } from "./selector-row.tsx";

afterEach(unmountView);

const inst = (workspace: string, path: string, extra: object = {}) => ({
  id: `w:${workspace}`,
  workspace,
  host: "m",
  wolf: "w",
  path,
  seenAt: "",
  presence: "online" as const,
  ...extra,
});
const A = inst("alpha", "/ws/alpha"),
  B = inst("beta", "/ws/beta");

describe("default workspace", () => {
  it("prefers the last viewed workspace, then the one holding the wolf's cwd, then the first", () => {
    assert.equal(pickDefaultInstance([A, B], "beta", "/ws/alpha/x")?.workspace, "beta");
    assert.equal(pickDefaultInstance([A, B], "gone", "/ws/beta/sub")?.workspace, "beta");
    assert.equal(pickDefaultInstance([A, B], undefined, undefined)?.workspace, "alpha");
    assert.equal(pickDefaultInstance([A], "beta", undefined)?.workspace, "alpha");
    assert.equal(pickDefaultInstance([], undefined, undefined), undefined);
  });
});

describe("thread filtering", () => {
  const rows = [{ id: "1", workspaceName: "alpha" }, { id: "2", workspaceName: "beta" }, { id: "h", workspaceName: "*" }, { id: "old" }];
  it("keeps the selected workspace's threads and the home thread; an absent field shows everywhere", () => {
    assert.deepEqual(
      threadsInWorkspace(rows, "alpha").map((r) => r.id),
      ["1", "h", "old"],
    );
    assert.deepEqual(
      threadsInWorkspace(rows, "beta").map((r) => r.id),
      ["2", "h", "old"],
    );
  });
});

describe("workspace dropdown visibility", () => {
  it("is hidden for one instance without repos (old wolfd) and shown otherwise", () => {
    assert.equal(showWorkspacePicker([A]), false);
    assert.equal(showWorkspacePicker([A, B]), true);
    assert.equal(showWorkspacePicker([inst("alpha", "/ws/alpha", { repos: [{ name: "a", rel: "a", kind: "git" }] })]), true);
  });
  it("renders nothing for a single plain instance", async () => {
    const m = await mountView(<InstanceSelect instances={[A]} current="w:alpha" onPick={() => undefined} />, { hash: "#/workspaces", api: {} });
    assert.equal(m.host.querySelector('button[aria-label="Workspace"]'), null);
  });
});

describe("multi-repo tree", () => {
  const raw = {
    kind: "workspace",
    branch: "wolf-name",
    path: "/ws/p",
    children: [
      { kind: "folder", branch: "notes", path: "/ws/p/notes", stats: { files: 2, lines: 0, testLines: 0 } },
      {
        kind: "base",
        path: "/ws/p/one",
        stats: { files: 1, lines: 10, testLines: 0 },
        children: [{ kind: "worktree", branch: "feat/x", path: "/w/x", health: { dirty: true } }],
      },
      { kind: "base", path: "/ws/p/two", stats: { files: 1, lines: 5, testLines: 0 } },
    ],
  };
  it("names the root after the workspace and lists folders and repos under it", () => {
    const s = buildScope(toBranchNode(raw, "/ws/p", "p"));
    assert.equal(s.name, "p");
    assert.deepEqual(s.children.map((c) => c.name).sort(), ["notes", "one", "two"]);
    assert.deepEqual(s.children.find((c) => c.name === "notes")!.flags, []);
  });
  it("groups branch health under the repo name and skips folders", async () => {
    const m = await mountView(<BranchHealth tree={raw} />, { hash: "#/workspaces", api: {} });
    const rows = [...m.host.querySelectorAll("li")].map((li) => (li.textContent ?? "").replace(/\s+/g, " ").trim());
    assert.deepEqual(
      rows.map((r) => r.replace(/dirty$/, "")),
      ["one", "feat/x", "two"],
    );
  });
  it("labels a checkout row by its branch with the folder path on hover, and a stray folder by its own name", async () => {
    const t = {
      kind: "workspace",
      path: "/ws/p",
      children: [
        {
          kind: "folder",
          branch: "apps",
          path: "/ws/p/feat-x--row-abc123",
          children: [{ kind: "folder", branch: "apps", path: "/ws/p/feat-x--row-abc123/apps" }],
        },
        { kind: "base", branch: "wolf/wren", path: "/ws/p/wren", stats: { files: 1, lines: 1, testLines: 0 } },
        { kind: "base", branch: "feat/y", path: "/ws/p/y-folder", stats: { files: 1, lines: 1, testLines: 0 } },
      ],
    };
    const s = buildScope(toBranchNode(t, "/ws/p", "p"));
    assert.deepEqual(s.children.map((c) => c.name).sort(), ["feat-x--row-abc123", "feat/y", "wolf/wren"]);
    assert.equal(s.children.find((c) => c.name === "feat/y")!.path, "/ws/p/y-folder");
    const m = await mountView(<BranchHealth tree={t} />, { hash: "#/workspaces", api: {} });
    const spans = [...m.host.querySelectorAll("li span[title]")].map((e) => [e.textContent, e.getAttribute("title")]);
    assert.deepEqual(spans, [
      ["wolf/wren", "/ws/p/wren"],
      ["feat/y", "/ws/p/y-folder"],
    ]);
  });
});
