/** Seam: the Workspaces page's "Show this thread's changes" target, shown only beside a pane that shows one thread; plus the pure neighbourThread helper. */
import { mountView, tick, unmountView } from "../../testing/mount-view.tsx";
import React from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";
import { neighbourThread } from "./bar-thread.ts";
import { PaneProvider, PaneScope } from "./pane-context.tsx";
import { SystemsProvider } from "../shell/systems-context.tsx";
import { WorkspacesPage } from "../../systems/workspaces/views/index.tsx";

afterEach(unmountView);

const V = () => null;
const systems = [
  { id: "thread", nav: [], routes: [{ id: "threads", path: "/threads", title: "Threads", view: V }] },
  { id: "workspaces", nav: [], routes: [{ id: "workspaces", path: "/workspaces", title: "Workspaces", view: V }] },
] as never;
const pane = (route: string) => ({ id: route, route, history: [] });
const layout = (...routes: string[]) => ({ v: 1 as const, panes: routes.map(pane), ratio: 0.5, full: null, focus: 0 });

describe("neighbourThread", () => {
  it("finds the thread shown by another pane", () => {
    assert.equal(neighbourThread(layout("/workspaces", "/threads?id=wolfa%2Ft1"), 0, systems), "wolfa/t1");
  });
  it("is null when the other pane is not a thread", () => {
    assert.equal(neighbourThread(layout("/workspaces", "/workspaces"), 0, systems), null);
  });
  it("ignores its own pane when it is the only one, even if that is a thread", () => {
    assert.equal(neighbourThread(layout("/threads?id=wolfa%2Ft1"), 0, systems), null);
  });
});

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
const requested: string[] = [];
const nf = async () => {
  throw Object.assign(new Error("not found"), { status: 404 });
};
const api = {
  registry: { instances: async () => ({ instances: [inst("i1", "alpha", "wolfa"), inst("i2", "beta", "wolfa"), inst("i3", "gamma", "wolfb")] }) },
  threads: {
    list: async ({ query }: { query: { wolf: string } }) => ({
      items: query.wolf === "wolfb" ? [{ id: "wolfb/t9", title: "Nine", wolf: "wolfb", workspaceName: "gamma" }] : [],
    }),
  },
  workspaceApi: {
    changes: async ({ path }: { path: { id: string } }) => {
      requested.push(path.id);
      return { sets: [] };
    },
    tree: nf,
    events: async function* () {
      throw Object.assign(new Error("not found"), { status: 404 });
    },
  },
};
Object.assign((globalThis as any).window, {
  history: { state: null, pushState() {}, replaceState() {} },
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
});

const mount = (hash: string) =>
  mountView(
    <SystemsProvider systems={systems} hidden={[]}>
      <PaneProvider systems={systems}>
        <PaneScope index={0}>
          <WorkspacesPage currentWolf="wolfa" />
        </PaneScope>
      </PaneProvider>
    </SystemsProvider>,
    { hash, api },
  );
const target = (host: Element) => host.querySelector('[data-testid="ws-row-1"] button[aria-label="Show this thread\'s changes"]') as HTMLButtonElement | null;

describe("workspaces target button", () => {
  it("is absent when Workspaces is the only pane", async () => {
    const m = await mount("#/~p=%2Fworkspaces&r=0.5&o=0");
    await tick(300);
    assert.equal(target(m.host), null);
  });
  it("is absent when the other pane is not a thread", async () => {
    const m = await mount("#/~p=%2Fworkspaces~%2Fworkspaces&r=0.5&o=0");
    await tick(300);
    assert.equal(target(m.host), null);
  });
  it("switches to that thread's wolf, workspace and thread scope", async () => {
    const m = await mount("#/~p=%2Fworkspaces~%2Fthreads%3Fid%3Dwolfb%252Ft9&r=0.5&o=0");
    await tick(300);
    const b = target(m.host) ?? assert.fail("no target button");
    await act(async () => {
      b.click();
      await tick(400);
    });
    assert.equal((m.host.querySelector('button[aria-label="Wolf"]')!.textContent ?? "").trim(), "wolfb");
    assert.match(m.host.querySelector('button[aria-label="Thread"]')!.textContent ?? "", /Nine/);
    assert.ok(requested.includes("wolfb/t9"));
  });
});
