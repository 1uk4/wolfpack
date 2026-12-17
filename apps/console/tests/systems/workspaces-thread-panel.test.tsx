/** Seam: the Workspace panel beside a thread, rendered over the demo backend (`?demo=1`). */
import { mountView, tick, unmountView, text } from "../helpers/mount-view.tsx";
import React from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { ThreadWorkspacePanel, orderSets } from "../../src/systems/workspaces/views/thread-panel.tsx";

afterEach(unmountView);

describe("thread workspace panel", () => {
	it("shows only this thread's sets, with each sub-agent set under its parent", async () => {
		const m = await mountView(<ThreadWorkspacePanel wolf="ada" threadId="t-us" onClose={() => {}} />, { hash: "#/x?demo=1", api: {} });
		await tick(400);
		const list = m.host.querySelector('[aria-label="Change sets"]')!;
		const rows = [...list.querySelectorAll("li")].map((li) => (li.textContent ?? "").replace(/\s+/g, " ").trim());
		assert.equal(rows.length, 3);
		assert.match(rows[0]!, /^s-us[+−]/);
		assert.match(rows[1]!, /^sub-agent s-us-a/);
		assert.match(rows[2]!, /^sub-agent s-us-b/);
		assert.doesNotMatch(text(m.host), /s-kb/);
		assert.ok(m.host.querySelector('a[href*="#/workspaces?"][href*="thread=t-us"]'));
	});

	it("orders a sub-agent set right after the set it came from", () => {
		const s = (id: string, parentSetId?: string) => ({ id, parentSetId, files: [] }) as never;
		assert.deepEqual(orderSets([s("b", "a"), s("a"), s("c")]).map((r) => [r.set.id, r.depth]), [["a", 0], ["b", 1], ["c", 0]]);
	});
});
