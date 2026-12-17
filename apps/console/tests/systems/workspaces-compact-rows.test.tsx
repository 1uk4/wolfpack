/** Seam: the Workspaces page in thread scope shows at most two rows above the file list (demo backend, `?demo=1`). */
import { mountView, tick, unmountView, text } from "../helpers/mount-view.tsx";
import React from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { ChangesPane } from "../../src/systems/workspaces/views/changes-pane.tsx";
import { WorkspacesPage } from "../../src/systems/workspaces/views/index.tsx";

afterEach(unmountView);

describe("workspaces compact rows", () => {
	it("shows the change set line in the header instead of the workspace-wide line", async () => {
		const m = await mountView(<WorkspacesPage />, { hash: "#/workspaces?instance=i-mac-wolfpack&thread=t-us&demo=1", api: {} });
		await tick(400);
		const stats = m.host.querySelector('[data-testid="ws-stats"]');
		assert.match(stats?.textContent ?? "", /^vs .+ · \+\d+ −\d+ · \d+ files? · v\d+/);
		assert.doesNotMatch(text(m.host), /open threads/);
		assert.doesNotMatch(stats?.textContent ?? "", /\b1 files\b/);
	});

	const f = (path: string, status: "A" | "M" | "D") => ({ path, status, added: 1, removed: 0, binary: false }) as never;
	const labels = (el: Element) => [...el.querySelectorAll("button[aria-pressed]")].map((b) => (b.textContent ?? "").trim()).filter((t) => /^(All|Added|Modified|Deleted)/.test(t));

	it("puts toggle, filter and only non-empty status chips on one row", async () => {
		const m = await mountView(<ChangesPane files={[f("a/x.ts", "A"), f("a/y.ts", "A"), f("b/z.ts", "M")]} selected={null} onOpen={() => {}} />, { hash: "#/x", api: {} });
		const row = m.host.querySelector('input[aria-label="Filter files"]')!.parentElement!;
		assert.ok(row.querySelector('[role="group"][aria-label="View"]'));
		assert.deepEqual(labels(row), ["All 3", "Added 2", "Modified 1"]);
	});

	it("shows no status chips when every file has the same status", async () => {
		const m = await mountView(<ChangesPane files={[f("a/x.ts", "A")]} selected={null} onOpen={() => {}} />, { hash: "#/x", api: {} });
		assert.deepEqual(labels(m.host), []);
	});
});
