/** Seams: scope model + treemap layout (pure), FileViewer rendered with fake fetchFile, lazy highlighter loader. */
import { dom } from "../../../testing/dom.ts";
import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { baseRepos, buildScope, toBranchNode, testRatio, entriesToNodes } from "./model.ts";
import { openThreads, setLabel, setOptionLabel } from "../service.ts";
import { layoutTreemap } from "./layout.ts";
import { loadHighlighter, resetHighlighter, highlightLines } from "./highlight.ts";
import { WorkspaceScope } from "./scope.tsx";
import { FileViewer } from "./file-viewer.tsx";

describe("scope model", () => {
  it("nests flat dirs under their parent and sorts by lines desc", () => {
    const s = buildScope({
      path: "/w",
      branch: "main",
      stats: { files: 9, lines: 100, testLines: 10 },
      health: { dirty: true },
      dirs: [
        { path: "a", files: 1, lines: 10, testLines: 0 },
        { path: "b", files: 5, lines: 70, testLines: 5 },
        { path: "b/x", files: 2, lines: 20, testLines: 0 },
        { path: "b/y", files: 3, lines: 50, testLines: 5 },
      ],
    });
    assert.deepEqual(
      s.children.map((c) => c.name),
      ["b", "a"],
    );
    assert.deepEqual(
      s.children[0]!.children.map((c) => c.name),
      ["y", "x"],
    );
    assert.deepEqual(s.flags, ["dirty"]);
  });
});

describe("base repos", () => {
  const tree = {
    kind: "workspace",
    path: "/w/proj",
    children: [
      {
        kind: "base",
        path: "/w/proj/home",
        stats: { files: 3, lines: 30, testLines: 3 },
        children: [{ kind: "worktree", path: "/w/proj/feat-x", children: [] }],
      },
      { kind: "base", path: "/w/proj/other", children: [] },
      { kind: "worktree", path: "/w/proj/feat-x", children: [] },
    ],
  };
  const repos = [
    { name: "home", rel: "home", kind: "git" as const },
    { name: "feat-x", rel: "feat-x", kind: "git" as const },
    { name: "other", rel: "other", kind: "git" as const },
  ];
  it("drops linked worktrees that an old backend lists as repos, keeping the base checkouts with their totals", () => {
    const r = baseRepos(tree, { path: "/w/proj", workspace: "proj", repos });
    assert.deepEqual(
      r.map((x) => [x.rel, x.path]),
      [
        ["home", "/w/proj/home"],
        ["other", "/w/proj/other"],
      ],
    );
    assert.equal(r[0]!.stats?.lines, 30);
  });
  it("ignores plain folders when a git repo exists", () => {
    const r = baseRepos(undefined, {
      path: "/w/p",
      workspace: "p",
      repos: [
        { name: "wren", rel: "wren", kind: "git" },
        { name: "stray", rel: "stray", kind: "folder" },
      ],
    });
    assert.deepEqual(
      r.map((x) => x.rel),
      ["wren"],
    );
  });
  it("keeps a folder-only workspace's folders", () => {
    const r = baseRepos({ kind: "workspace", path: "/w/f", children: [] }, { path: "/w/f", workspace: "f", repos: [{ name: "a", rel: "a", kind: "folder" }] });
    assert.deepEqual(
      r.map((x) => x.rel),
      ["a"],
    );
  });
});

describe("treemap layout", () => {
  it("tiles the area with proportional rects", () => {
    const items = [
      { n: "a", v: 50 },
      { n: "b", v: 30 },
      { n: "c", v: 20 },
    ];
    const r = layoutTreemap(items, (i) => i.v, 100, 100);
    const area = (x: { w: number; h: number }) => x.w * x.h;
    assert.equal(Math.round(r.reduce((s, x) => s + area(x), 0)), 10000);
    assert.deepEqual(
      r.map((x) => Math.round(area(x))),
      [5000, 3000, 2000],
    );
    for (const x of r) assert.ok(x.x >= 0 && x.y >= 0 && x.x + x.w <= 100.0001 && x.y + x.h <= 100.0001);
  });
});

describe("highlighter", () => {
  afterEach(() => resetHighlighter());
  it("imports only on first use, once", async () => {
    let calls = 0;
    const importer = async () => {
      calls++;
      return { highlight: () => ({ value: '<span class="hljs-keyword">a\nb</span>' }) };
    };
    assert.equal(calls, 0);
    const h = await loadHighlighter(importer);
    await loadHighlighter(importer);
    assert.equal(calls, 1);
    assert.deepEqual(highlightLines(h, "a\nb", "typescript"), ['<span class="hljs-keyword">a</span>', '<span class="hljs-keyword">b</span>']);
  });
});

describe("FileViewer", () => {
  let root: Root | undefined;
  afterEach(() => {
    act(() => root?.unmount());
    root = undefined;
    resetHighlighter();
  });
  const fakeHl = async () => ({ highlight: (c: string) => ({ value: c }) });
  async function show(fetchFile: (p: string) => Promise<never>, extra: Partial<Parameters<typeof FileViewer>[0]> = {}) {
    const el = dom.document.createElement("div");
    dom.document.body.appendChild(el);
    root = createRoot(el as unknown as HTMLElement);
    await act(async () => {
      root!.render(<FileViewer path="a.ts" fetchFile={fetchFile} importer={fakeHl} {...extra} />);
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    return el;
  }
  const file = (o: object) => async () => ({ path: "a.ts", size: 10, binary: false, truncated: false, ...o }) as never;

  it("pins the selected line range and marks changed lines", async () => {
    const pins: unknown[] = [];
    const el = await show(file({ content: "l1\nl2\nl3\nl4" }), { changed: { startLine: 2, endLine: 3 }, onPin: (p) => pins.push(p) });
    assert.deepEqual(
      [...el.querySelectorAll("[data-changed]")].map((n) => n.getAttribute("data-line")),
      ["2", "3"],
    );
    const click = (n: number, shiftKey = false) =>
      act(async () => {
        el.querySelector(`[aria-label="Select line ${n}"]`)!.dispatchEvent(Object.assign(new Event("click", { bubbles: true }), { shiftKey }));
      });
    await click(2);
    await click(4, true);
    const pin = [...el.querySelectorAll("button")].find((b) => /^Pin/.test(b.textContent ?? ""))!;
    await act(async () => {
      pin.dispatchEvent(new Event("click", { bubbles: true }));
    });
    assert.deepEqual(pins, [{ path: "a.ts", startLine: 2, endLine: 4 }]);
  });
  it("shows binary, truncated and denied states", async () => {
    assert.match((await show(file({ binary: true }))).textContent!, /binary file/);
    act(() => root?.unmount());
    assert.match((await show(file({ content: "x", truncated: true }))).textContent!, /truncated/);
    act(() => root?.unmount());
    assert.match(
      (
        await show((async () => {
          throw Object.assign(new Error("no"), { reason: "denied" });
        }) as never)
      ).textContent!,
      /hidden for safety/,
    );
  });
});

import { AnnotatedTree } from "./annotated-tree.tsx";
describe("AnnotatedTree with listDir", () => {
  it("lists the root on mount and opens a clicked file", async () => {
    const asked: string[] = [];
    const opened: string[] = [];
    const listDir = async (d: string) => {
      asked.push(d);
      return { dirs: [], files: [{ path: "src/a.ts", lines: 5, testLines: 0 }] };
    };
    const el = dom.document.createElement("div");
    dom.document.body.appendChild(el);
    const r = createRoot(el as unknown as HTMLElement);
    const ev = () => new Event("click", { bubbles: true });
    await act(async () => {
      r.render(
        <AnnotatedTree
          root={{ name: "w", path: "/w", files: 1, lines: 5, testLines: 0, flags: [], children: [] }}
          listDir={listDir}
          onOpenFile={(p) => opened.push(p)}
        />,
      );
    });
    await act(async () => {
      await new Promise((x) => setTimeout(x, 0));
    });
    assert.deepEqual(asked, [""]);
    await act(async () => {
      [...el.querySelectorAll("button")].find((b) => b.textContent === "a.ts")!.dispatchEvent(ev());
    });
    assert.deepEqual(opened, ["src/a.ts"]);
    act(() => r.unmount());
  });
});

describe("WorkspaceScope base view", () => {
  it("loads the root's first level on mount, and expands a child dir", async () => {
    const calls: string[] = [];
    const listDir = async (d: string) => {
      calls.push(d);
      return d === ""
        ? { dirs: [{ path: "apps", files: 2, lines: 20, testLines: 0 }], files: [] }
        : { dirs: [], files: [{ path: "apps/a.ts", lines: 5, testLines: 0 }] };
    };
    const el = document.createElement("div");
    document.body.append(el);
    const root: Root = createRoot(el);
    await act(async () => {
      root.render(
        <WorkspaceScope
          tree={{ path: "/w", branch: "main", stats: { files: 2, lines: 20, testLines: 0 } }}
          root="/w"
          listDir={listDir}
          fetchFile={async () => {
            throw new Error("x");
          }}
        />,
      );
    });
    assert.deepEqual(calls, [""]);
    assert.match(el.textContent ?? "", /apps/);
    const btn = el.querySelector('button[aria-label="Expand apps"]') as HTMLButtonElement;
    await act(async () => {
      btn.click();
    });
    assert.match(el.textContent ?? "", /a\.ts/);
    await act(async () => {
      root.unmount();
    });
  });

  it("draws treemap cells from the listed root entries", async () => {
    const listDir = async () => ({ dirs: [{ path: "apps", files: 2, lines: 20, testLines: 0 }], files: [{ path: "a.ts", lines: 5, testLines: 0 }] });
    const el = document.createElement("div");
    document.body.append(el);
    const root: Root = createRoot(el);
    await act(async () => {
      root.render(
        <WorkspaceScope
          tree={{ path: "/w", branch: "main", stats: { files: 2, lines: 25, testLines: 0 } }}
          root="/w"
          listDir={listDir}
          fetchFile={async () => {
            throw new Error("x");
          }}
        />,
      );
    });
    const tm = [...el.querySelectorAll("button")].find((b) => b.textContent === "Treemap") as HTMLButtonElement;
    await act(async () => {
      tm.click();
    });
    await act(async () => {
      await new Promise((x) => setTimeout(x, 0));
    });
    assert.deepEqual([...el.querySelectorAll("[data-cell]")].map((c) => c.getAttribute("data-cell")).sort(), ["a.ts", "apps"]);
    await act(async () => {
      root.unmount();
    });
  });

  it("tells how much of a truncated file is shown", async () => {
    const el = document.createElement("div");
    document.body.append(el);
    const root: Root = createRoot(el);
    const content = Array.from({ length: 2000 }, (_, i) => `l${i}`).join("\n");
    await act(async () => {
      root.render(<FileViewer path="big.ts" fetchFile={async () => ({ path: "big.ts", size: 2_400_000, binary: false, truncated: true, content })} />);
    });
    await act(async () => {
      await new Promise((x) => setTimeout(x, 50));
    });
    assert.match(el.textContent ?? "", /Showing the first 2,000 lines of a 2\.4 MB file/);
    await act(async () => {
      root.unmount();
    });
  });
});

describe("workspace page data rules", () => {
  it("lists only open threads, keeping sub-agents under open parents", () => {
    const t = (id: string, extra: object = {}) => ({ id, title: id, wolf: "w", ...extra });
    const out = openThreads([t("a"), t("b", { closed: true }), t("a1", { parentThreadId: "a" }), t("b1", { parentThreadId: "b" })]);
    assert.deepEqual(
      out.map((x) => x.id),
      ["a", "a1", "b1"],
    ); // b1 is open: top level under a closed parent
    assert.equal(out.find((x) => x.id === "b1")!.parentThreadId, undefined);
  });
  it("shows an open sub-agent at top level when its parent is closed or missing", () => {
    const t = (id: string, extra: object = {}) => ({ id, title: id, wolf: "w", ...extra });
    const out = openThreads([t("p", { closed: true }), t("c", { parentThreadId: "p" }), t("o", { parentThreadId: "gone" })]);
    assert.deepEqual(out, [
      { id: "c", title: "c", wolf: "w" },
      { id: "o", title: "o", wolf: "w" },
    ]);
  });
  it("titles a wolf's home thread with the wolf's name, not Home", () => {
    const out = openThreads([
      { id: "w/home", title: "Home", wolf: "w", kind: "home" },
      { id: "f", title: "Feature", wolf: "w", kind: "feature" },
    ]);
    assert.deepEqual(
      out.map((x) => x.title),
      ["w", "Feature"],
    );
    assert.deepEqual(
      out.map((x) => x.home === true),
      [true, false],
    ); // the selector lists the home thread first with the wolf icon
  });
  it("orders the file tree directories first, then by line count", () => {
    const out = entriesToNodes({
      dirs: [
        { path: "small", files: 1, lines: 5, testLines: 0 },
        { path: "big", files: 9, lines: 900, testLines: 0 },
      ],
      files: [
        { path: "huge.json", lines: 20000, testLines: 0 },
        { path: "a.md", lines: 3, testLines: 0 },
      ],
    });
    assert.deepEqual(
      out.map((n) => n.name),
      ["big", "small", "huge.json", "a.md"],
    );
  });
  it("keeps the larger of real root counts and the worktree sum", () => {
    const n = toBranchNode(
      {
        kind: "workspace",
        path: "/r",
        stats: { files: 50, lines: 40, testLines: 0 },
        children: [{ kind: "base", path: "/r", stats: { files: 5, lines: 100, testLines: 10 } }],
      },
      "/r",
    );
    assert.deepEqual([n.stats?.files, n.stats?.lines, n.stats?.testLines], [50, 100, 10]);
  });
  it("names sets in a picker by thread title, never by id", () => {
    const s = (id: string, threadId: string, extra: object = {}) => ({ id, threadId, version: 2, files: [], ...extra }) as never;
    const th = [
      { id: "t1", title: "Workspaces: live change sets" },
      { id: "t2", title: "Sub task" },
    ];
    const a = s("cc37631a-0000", "t1"),
      b = s("dd11", "t2", { parentSetId: "cc37631a-0000" });
    assert.equal(setOptionLabel(b, [a, b], th), "Sub task · v2 (from Workspaces: live change sets)");
    assert.ok(!setOptionLabel(a, [a, b], th).includes("cc37"));
  });
  it("sums the repo root from its worktrees", () => {
    const n = toBranchNode(
      {
        kind: "workspace",
        path: "/r",
        stats: { files: 0, lines: 0, testLines: 0 },
        children: [{ kind: "base", path: "/r", stats: { files: 5, lines: 100, testLines: 10 } }],
      },
      "/r",
    );
    assert.deepEqual([n.stats?.files, n.stats?.lines, n.stats?.testLines], [5, 100, 10]);
  });
  it("never reports a test share above 100%", () => {
    assert.equal(testRatio({ lines: 100, testLines: 70 }), 0.7);
    assert.equal(testRatio({ lines: 0, testLines: 0 }), null);
  });
  it("labels a set by thread title, and never by a raw uuid", () => {
    assert.equal(setLabel({ threadId: "t1" }, [{ id: "t1", title: "Console UI" }]), "Console UI");
    assert.equal(setLabel({ threadId: "cc376319-da42-4fc1-9c07-7a3910d1c8c6" }, []), "thread cc37…");
  });
});
