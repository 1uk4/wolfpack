import { mountView, unmountView } from "../helpers/mount-view.tsx";
import { act, useState } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

const { PanelHost, useLocalPanelState } = await import("../../src/shared/panel-host.tsx");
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
	it("offers Back to this thread for a wolf-only thread only once the scope widens", async () => {
		function Page() {
			const [scope, setScope] = useState<{ wolf?: string }>({ wolf: "howler" });
			return <><button type="button" id="widen" onClick={() => setScope({})} /><PanelHost {...props} tab="activity" scope={scope} scopeOptions={{ wolf: "howler" }} /></>;
		}
		const m = await mountView(<Page />, { hash: "#/", api });
		assert.doesNotMatch(m.host.textContent ?? "", /Back to this thread/);
		await act(async () => { (m.host.querySelector("#widen") as HTMLElement).click(); });
		assert.match(m.host.textContent ?? "", /Back to this thread/);
	});
	it("a thread page mounts it with local state that follows the thread's wolf and feature", async () => {
		function Panel({ wolf, feature }: { wolf: string; feature?: string }) {
			const p = useLocalPanelState({ wolf, feature });
			return <PanelHost {...props} {...p} scopeOptions={{ wolf, feature }} />;
		}
		function Page() {
			const [t, setT] = useState<{ wolf: string; feature?: string }>({ wolf: "howler", feature: "f1" });
			return <><button type="button" id="next" onClick={() => setT({ wolf: "ranger" })} /><Panel {...t} /></>;
		}
		const m = await mountView(<Page />, { hash: "#/", api });
		const label = () => m.host.querySelector("button[aria-label^='Scope:']")?.getAttribute("aria-label");
		assert.equal(label(), "Scope: howler · f1");
		await act(async () => { (m.host.querySelector("#next") as HTMLElement).click(); });
		assert.equal(label(), "Scope: ranger");
	});
});
