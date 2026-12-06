import { mountView, unmountView } from "../helpers/mount-view.tsx";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

const { PanelHost } = await import("../../src/shared/panel-host.tsx");
afterEach(unmountView);

const api = { wolves: { list: async () => ({ items: [{ name: "howler", status: "active" }] }) } } as never;
const views = [{ id: "activity", label: "Activity", view: () => <p>a</p> }, { id: "memory", label: "Memory", view: () => <p>m</p> }];
const props = { views, open: true, onClose: () => {}, onTabChange: () => {}, onScopeChange: () => {}, layout: "side" as const };

describe("PanelHost", () => {
	it("Open in Knowledge links to #/kb with the current tab and scope", async () => {
		const m = await mountView(<PanelHost {...props} tab="memory" scope={{ wolf: "howler", feature: "f1" }} knowledgeLink />, { hash: "#/", api });
		assert.equal(m.host.querySelector("a[aria-label='Open in Knowledge']")?.getAttribute("href"), "#/kb?wolf=howler&feature=f1&tab=memory");
	});
	it("shows no Knowledge link unless knowledgeLink is set", async () => {
		const m = await mountView(<PanelHost {...props} tab="memory" scope={{}} />, { hash: "#/", api });
		assert.equal(m.host.querySelector("a[aria-label='Open in Knowledge']"), null);
	});
	it("offers Back to this thread whenever the scope differs from the page's own", async () => {
		const m = await mountView(<PanelHost {...props} tab="activity" scope={{ wolf: "howler" }} scopeOptions={{ wolf: "howler", feature: "f1" }} />, { hash: "#/", api });
		assert.match(m.host.textContent ?? "", /Back to this thread/);
	});
});
