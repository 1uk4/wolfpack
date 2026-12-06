import { location, mountView, unmountView } from "../../helpers/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

const { KnowledgeDock } = await import("../../../src/systems/graph/views/KnowledgeDock.tsx");

afterEach(unmountView);

describe("Knowledge dock", () => {
	it("makes the tab row the panel header: no title text, one close button, and the selection reaches whichever tab is open", async () => {
		const seen: Array<string | undefined> = [];
		const views = [
			{ id: "kb", label: "Knowledge", view: (p: { focusNode?: string }) => { seen.push(p.focusNode); return <p>kb body</p>; } },
			{ id: "memory", label: "Memory", view: (p: { focusNode?: string }) => { seen.push(p.focusNode); return <p>memory body</p>; } },
		];
		location.hash = "#/kb?tab=memory";
		const m = await mountView(<KnowledgeDock views={views} open onClose={() => {}} focusNode="ent:kb-a-1" onFocusNode={() => {}} layout="side" />, { hash: "#/kb?tab=memory", api: {} as never });
		assert.equal(m.host.querySelector("h2"), null);
		assert.deepEqual([...m.host.querySelectorAll("[role=tab]")].map((t) => t.textContent), ["Knowledge", "Memory"]);
		assert.equal(m.host.querySelectorAll("button[aria-label=Close]").length, 1);
		assert.match(m.host.textContent ?? "", /memory body/);
		assert.equal(seen.at(-1), "ent:kb-a-1");
	});
});

describe("Knowledge dock on a phone", () => {
	it("renders nothing while closed and the bottom sheet with the tabs inside once open", async () => {
		const { setWide } = await import("../../helpers/dom.ts");
		setWide(false);
		const views = [{ id: "kb", label: "Knowledge", view: () => <p>kb body</p> }, { id: "memory", label: "Memory", view: () => <p>memory body</p> }];
		const closed = await mountView(<KnowledgeDock views={views} open={false} onClose={() => {}} focusNode={null} onFocusNode={() => {}} />, { hash: "#/kb", api: {} as never });
		assert.equal(document.querySelector("[role=dialog]"), null);
		unmountView();
		const m = await mountView(<KnowledgeDock views={views} open onClose={() => {}} focusNode="ent:kb-a-1" onFocusNode={() => {}} />, { hash: "#/kb", api: {} as never });
		const dlg = document.querySelector("[role=dialog][data-layout=bottom]");
		assert.ok(dlg?.querySelector("[data-grabber]"));
		assert.equal(dlg?.querySelectorAll("[role=tab]").length, 2);
		assert.match(dlg?.textContent ?? "", /kb body/);
		// The tab row is the header: no separate title, but the sheet keeps its name.
		assert.equal(dlg?.querySelector("h2"), null);
		assert.equal(dlg?.getAttribute("aria-label"), "Knowledge");
		assert.equal(dlg?.querySelectorAll("button[aria-label=Close]").length, 1);
		// The tabs stay put at the top of the sheet; only the body scrolls.
		assert.equal(dlg?.querySelector("[role=tablist]")?.closest(".overflow-y-auto"), null);
		void closed; void m;
	});
});
