/** Seam: the Workspace panel beside a thread, rendered over the demo backend (`?demo=1`). */
import { mountView, tick, unmountView, text } from "../../../testing/mount-view.tsx";
import React from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { WorkspacesPage } from "./index.tsx";
import { ThreadWorkspacePanel, orderSets } from "./thread-panel.tsx";

afterEach(unmountView);

describe("thread workspace panel", () => {
  it("says the wolf does not track changes yet on a 404, without the error state", async () => {
    const api = {
      threads: { list: async () => ({ items: [] }) },
      workspaceApi: {
        changes: async () => {
          throw Object.assign(new Error("not found"), { status: 404 });
        },
      },
    };
    const m = await mountView(<ThreadWorkspacePanel wolf="ada" threadId="t-us" onClose={() => {}} />, { hash: "#/x", api });
    await tick(100);
    assert.match(text(m.host), /doesn't track workspace changes yet\. It will after the next update\./);
    assert.doesNotMatch(text(m.host), /could not be loaded|Retry/);
  });

  it("shows only this thread's sets, with each sub-agent set under its parent", async () => {
    const m = await mountView(<ThreadWorkspacePanel wolf="ada" threadId="t-us" onClose={() => {}} />, { hash: "#/x?demo=1", api: {} });
    await tick(400);
    const list = m.host.querySelector('[aria-label="Change sets"]')!;
    const rows = [...list.querySelectorAll("li")].map((li) => (li.textContent ?? "").replace(/\s+/g, " ").trim());
    assert.equal(rows.length, 3);
    assert.match(rows[0]!, /^usage report\s*[+−]/);
    assert.match(rows[1]!, /^usage report · hub counters/);
    assert.match(rows[2]!, /^usage report · console tables/);
    assert.doesNotMatch(text(m.host), /s-kb/);
    assert.ok(m.host.querySelector('a[href*="#/workspaces?"][href*="thread=t-us"]'));
  });

  it("orders a sub-agent set right after the set it came from", () => {
    const s = (id: string, parentSetId?: string) => ({ id, parentSetId, files: [] }) as never;
    assert.deepEqual(
      orderSets([s("b", "a"), s("a"), s("c")]).map((r) => [r.set.id, r.depth]),
      [
        ["a", 0],
        ["b", 1],
        ["c", 0],
      ],
    );
  });

  it("shows the not-updated notice on the Workspaces page when the wolf lacks the routes", async () => {
    const nf = async () => {
      throw Object.assign(new Error("not found"), { status: 404 });
    };
    const inst = { id: "i1", workspace: "wp", host: "box", wolf: "ada", path: "/srv/wp", seenAt: "2026-01-01T00:00:00Z", presence: "online" };
    const api = {
      registry: { instances: async () => ({ instances: [inst] }) },
      threads: { list: async () => ({ items: [] }) },
      workspaceApi: {
        changes: nf,
        tree: nf,
        events: async function* () {
          throw Object.assign(new Error("not found"), { status: 404 });
        },
      },
    };
    const m = await mountView(<WorkspacesPage />, { hash: "#/workspaces", api });
    await tick(100);
    assert.match(text(m.host), /doesn't track workspace changes yet\. It will after the next update\./);
    assert.doesNotMatch(text(m.host), /could not be loaded/);
  });
});
