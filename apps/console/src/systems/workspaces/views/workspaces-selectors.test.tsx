/** Seam: the Workspaces page selector row (Workspace and Thread dropdowns) over the demo backend (`?demo=1`). */
import { mountView, tick, unmountView, text } from "../../../testing/mount-view.tsx";
import React from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";
import { ThreadSelect } from "./selector-row.tsx";
import { BranchHealth, attentionCount } from "./branch-health.tsx";
import { WorkspacesPage } from "./index.tsx";

afterEach(unmountView);

const key = (el: Element, k: string) => {
  const e = new (globalThis as any).window.Event("keydown", { bubbles: true, cancelable: true });
  Object.assign(e, { key: k });
  el.dispatchEvent(e);
};
const open = async (host: Element, label: string) => {
  await act(async () => {
    key(host.querySelector(`button[aria-label="${label}"]`)!, "Enter");
    await tick();
  });
  return document.body.querySelector('[role="menu"]') as HTMLElement;
};
const items = (menu: HTMLElement) => [...menu.querySelectorAll('[role="menuitem"]')].map((e) => (e.textContent ?? "").replace(/\s+/g, " ").trim());

describe("workspaces selector row", () => {
  it("has no left rail and lists wolves under their machine", async () => {
    const m = await mountView(<WorkspacesPage />, { hash: "#/workspaces?instance=i-mac-wolfpack&demo=1", api: {} });
    await tick(400);
    assert.equal(m.host.querySelector('aside[aria-label="Workspaces"]'), null);
    const menu = await open(m.host, "Wolf");
    assert.match(menu.textContent ?? "", /mac-demo.*adajuno.*remote-1/);
    assert.match(items(menu).join("|"), /^ada\|juno\|/);
  });

  it("lists threads with base first and sub-agents nested; choosing one selects its set and writes the URL", async () => {
    const m = await mountView(<WorkspacesPage />, { hash: "#/workspaces?instance=i-mac-wolfpack&demo=1", api: {} });
    await tick(400);
    const menu = await open(m.host, "Thread");
    const rows = items(menu);
    const us = rows.findIndex((r) => r.startsWith("usage report") && !r.includes("·"));
    assert.ok(us >= 0);
    assert.match(rows[us + 1]!, /^usage report · hub counters/);
    assert.match(rows[us + 2]!, /^usage report · console tables/);
    assert.equal(rows[0], "base · read-only files");
    const pick = [...menu.querySelectorAll('[role="menuitem"]')][us] as HTMLElement;
    await act(async () => {
      pick.click();
      await tick(400);
    });
    assert.match(window.location.hash, /thread=t-us/);
    assert.match(m.host.querySelector('button[aria-label="Thread"]')!.textContent ?? "", /usage report/);
    assert.match(text(m.host), /vs /);
  });

  it("opens on base with its own icon, and Branches opens a sheet that holds branch health", async () => {
    const m = await mountView(<WorkspacesPage />, { hash: "#/workspaces?instance=i-mac-wolfpack&demo=1", api: {} });
    await tick(400);
    const trig = m.host.querySelector('button[aria-label="Thread"]')!;
    assert.match(trig.textContent ?? "", /base · read-only files/);
    assert.ok(trig.querySelector("svg.lucide-folder-tree"));
    assert.equal(m.host.querySelector('ul[aria-label="Branches"]'), null);
    const b = [...m.host.querySelectorAll("button")].find((x) => (x.textContent ?? "").startsWith("Branches"))!;
    assert.ok(/\d/.test(b.textContent ?? ""));
    await act(async () => {
      b.click();
      await tick();
    });
    assert.ok(document.body.querySelector('[role="dialog"] ul[aria-label="Branches"]'));
  });

  it("shows the wolf icon for the main thread (home), a branch glyph for features and a folder icon for base", async () => {
    const m = await mountView(
      <ThreadSelect
        wolf="w"
        value="base"
        onPick={() => undefined}
        threads={[
          { id: "w/home", title: "w", home: true, added: 0, removed: 0 },
          { id: "f1", title: "Feature", added: 1, removed: 2 },
        ]}
      />,
      { hash: "#/workspaces?demo=1", api: {} },
    );
    const menu = await open(m.host, "Thread");
    const rows = [...menu.querySelectorAll('[role="menuitem"]')];
    assert.ok(rows[0]!.querySelector("svg.lucide-folder-tree"));
    assert.equal(rows[1]!.querySelector("svg.lucide-git-branch"), null);
    assert.ok(rows[2]!.querySelector("svg.lucide-git-branch"));
  });
});

describe("branch health rows", () => {
  const n = (branch: string, o: object = {}, children: unknown[] = []) => ({ branch, name: branch, ...o, children });
  const tree = {
    kind: "workspace",
    name: "ws",
    children: [
      n("wolf/1uk4", {}, [
        n("wolf/1uk4", {}, [n("feat/a", { health: { dirty: true } }), n("")]),
        n("feat/b", { safeToDelete: true, health: { merged: true } }),
      ]),
      n(""),
    ],
  };
  it("renders one row per branch: no empty row, no duplicate of the base branch", async () => {
    const m = await mountView(<BranchHealth tree={tree} />, { hash: "#/workspaces?demo=1", api: {} });
    const rows = [...m.host.querySelectorAll("li")].map((li) => li.querySelector("span")!.textContent);
    assert.deepEqual(rows, ["wolf/1uk4", "feat/a", "feat/b"]);
    assert.equal(attentionCount(tree), 2);
  });
});

describe("workspace dropdown", () => {
  it("lists only the instances of the selected wolf", async () => {
    const inst = (id: string, workspace: string, wolf: string) => ({
      id,
      workspace,
      host: "box",
      wolf,
      path: `/srv/${workspace}`,
      seenAt: "2026-01-01T00:00:00Z",
      presence: "online",
      repos: [{ rel: ".", kind: "git" }],
    });
    const nf = async () => {
      throw Object.assign(new Error("not found"), { status: 404 });
    };
    const instances = [inst("i1", "alpha", "wolfa"), inst("i2", "beta", "wolfa"), inst("i3", "gamma", "wolfb")];
    const api = {
      registry: { instances: async () => ({ instances }) },
      threads: { list: async () => ({ items: [] }) },
      workspaceApi: {
        changes: nf,
        tree: nf,
        events: async function* () {
          throw Object.assign(new Error("not found"), { status: 404 });
        },
      },
    };
    const m = await mountView(<WorkspacesPage />, { hash: "#/workspaces?instance=i1", api });
    await tick(400);
    const menu = await open(m.host, "Workspace");
    assert.deepEqual(items(menu), ["alpha", "beta"]);
  });

  it("header is exactly two rows: Wolf and Workspace, then Thread", async () => {
    const inst = (id: string, workspace: string, wolf: string) => ({
      id,
      workspace,
      host: "box",
      wolf,
      path: `/srv/${workspace}`,
      seenAt: "2026-01-01T00:00:00Z",
      presence: "online",
      repos: [{ rel: ".", kind: "git" }],
    });
    const nf = async () => {
      throw Object.assign(new Error("not found"), { status: 404 });
    };
    const instances = [inst("i1", "alpha", "wolfa"), inst("i2", "beta", "wolfa"), inst("i3", "gamma", "wolfb")];
    const api = {
      registry: { instances: async () => ({ instances }) },
      threads: { list: async () => ({ items: [] }) },
      workspaceApi: {
        changes: nf,
        tree: nf,
        events: async function* () {
          throw Object.assign(new Error("not found"), { status: 404 });
        },
      },
    };
    const m = await mountView(<WorkspacesPage />, { hash: "#/workspaces?instance=i1", api });
    await tick(400);
    const r1 = m.host.querySelector('[data-testid="ws-row-1"]') ?? assert.fail("no row 1");
    const r2 = m.host.querySelector('[data-testid="ws-row-2"]') ?? assert.fail("no row 2");
    const labels = (r: Element) =>
      [...r.querySelectorAll("button[aria-label]")].map((b) => b.getAttribute("aria-label")).filter((l) => ["Wolf", "Workspace", "Thread"].includes(l!));
    assert.deepEqual(labels(r1), ["Wolf", "Workspace"]);
    assert.deepEqual(labels(r2), ["Thread"]);
    assert.equal(m.host.querySelectorAll('[data-testid="ws-header"] > [data-testid^="ws-row-"]').length, 2);
  });

  it("the Wolf trigger shows the wolf passed in from context, with no instance in the URL", async () => {
    const m = await mountView(<WorkspacesPage currentWolf="juno" />, { hash: "#/workspaces?demo=1", api: {} });
    await tick(400);
    assert.match(m.host.querySelector('button[aria-label="Wolf"]')!.textContent ?? "", /juno/);
  });

  it("the Wolf trigger names the wolf when another of its workspaces is open", async () => {
    const inst = (id: string, workspace: string, wolf: string) => ({
      id,
      workspace,
      host: "box",
      wolf,
      path: `/srv/${workspace}`,
      seenAt: "2026-01-01T00:00:00Z",
      presence: "online",
      repos: [{ rel: ".", kind: "git" }],
    });
    const nf = async () => {
      throw Object.assign(new Error("not found"), { status: 404 });
    };
    const instances = [inst("i1", "alpha", "wolfa"), inst("i2", "beta", "wolfa"), inst("i3", "gamma", "wolfb")];
    const api = {
      registry: { instances: async () => ({ instances }) },
      threads: { list: async () => ({ items: [] }) },
      workspaceApi: {
        changes: nf,
        tree: nf,
        events: async function* () {
          throw Object.assign(new Error("not found"), { status: 404 });
        },
      },
    };
    const m = await mountView(<WorkspacesPage />, { hash: "#/workspaces?instance=i2", api });
    await tick(400);
    assert.equal((m.host.querySelector('button[aria-label="Wolf"]')!.textContent ?? "").trim(), "wolfa");
  });

  it("changes and diff sit in a container-query wrapper with no fixed height", async () => {
    const m = await mountView(<WorkspacesPage />, { hash: "#/workspaces?instance=i-mac-wolfpack&thread=t-us&demo=1", api: {} });
    await tick(400);
    const w = m.host.querySelector('[data-testid="ws-changes"]') ?? assert.fail("no wrapper");
    assert.match(w.className, /@container/);
    assert.match(w.className, /@4xl:flex-row/);
    assert.doesNotMatch(w.className, /(?:^|\s)(?:h|min-h|max-h)-\[\d+px\]|\blg:/);
  });
});
