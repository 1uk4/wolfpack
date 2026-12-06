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
