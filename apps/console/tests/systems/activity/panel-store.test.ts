/** The Activity panel's remembered state: open by default on a wide screen only, the old collapsed flag still honoured, the toolbar badge counting what arrived while closed. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createPanelStore, tabOf, type StorageLike } from "../../../src/systems/activity/api/panel-store.ts";

const memoryStorage = (init: Record<string, string> = {}): StorageLike & { data: Record<string, string> } => {
	const data = { ...init };
	return { data, getItem: (k) => data[k] ?? null, setItem: (k, v) => { data[k] = v; } };
};

describe("activity panel store", () => {
	it("opens by default on a wide screen and stays closed on a phone, and the saved flag beats the default", () => {
		const wide = createPanelStore(memoryStorage(), () => false);
		wide.init();
		assert.equal(wide.get().open, true);
		const phone = createPanelStore(memoryStorage(), () => true);
		phone.init();
		assert.equal(phone.get().open, false);
		const saved = createPanelStore(memoryStorage({ "wolfpack.graph.activityFeed.open": "0" }), () => false);
		saved.init();
		assert.equal(saved.get().open, false);
	});

	it("reads the earlier collapsed flag when no open flag is saved, and a toggle saves the new flag under the open key", () => {
		const st = memoryStorage({ "wolfpack.graph.activityFeed.collapsed": "0" });
		const s = createPanelStore(st, () => true);
		s.init();
		assert.equal(s.get().open, true);
		s.toggle(false);
		assert.equal(st.data["wolfpack.graph.activityFeed.open"], "0");
		assert.equal(s.get().open, false);
	});

	it("remembers the tab under the old key and falls back to All when Memory is off", () => {
		const st = memoryStorage();
		const s = createPanelStore(st, () => false);
		s.init();
		s.setTab("memory");
		assert.equal(st.data["wolfpack.graph.activityFeed.tab"], "memory");
		assert.equal(tabOf(s.get(), true), "memory");
		assert.equal(tabOf(s.get(), false), "all");
	});

	it("counts lines newer than the seen mark while closed, and opening moves the mark to the newest line", () => {
		const st = memoryStorage({ "wolfpack.graph.activity.seenUpTo": "100" });
		const s = createPanelStore(st, () => true, () => 999);
		s.init();
		s.sync([90, 110, 120]);
		assert.equal(s.get().unseen, 2);
		s.toggle(true);
		s.sync([90, 110, 120]);
		assert.equal(s.get().unseen, 0);
		assert.equal(st.data["wolfpack.graph.activity.seenUpTo"], "120");
		s.toggle(false);
		s.sync([90, 110, 120, 130]);
		assert.equal(s.get().unseen, 1);
	});

	it("a first visit counts what is already in the feed as seen", () => {
		const s = createPanelStore(memoryStorage(), () => true, () => 500);
		s.init();
		s.sync([100, 400]);
		assert.equal(s.get().unseen, 0);
	});
});
