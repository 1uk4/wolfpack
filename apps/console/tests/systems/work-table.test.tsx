import { mountView, text, tick, unmountView } from "../helpers/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";

const { WorkPage } = await import("../../src/systems/work/views/index.tsx");

afterEach(unmountView);

const row = (o: { id: string; title: string; kind: string; stage: string } & Record<string, unknown>) => ({ dependsOn: [] as string[], domain: "alpha", ...o });
const INIT = "work-alpha-Init001";
const FEAT = "work-alpha-Feat001";
const items = () => [
	row({ id: INIT, title: "Launch", kind: "initiative", stage: "plan" }),
	row({ id: FEAT, title: "Ship the console", kind: "feature", stage: "in_build", partOf: INIT, assignee: "wolf1", created: "2026-12-01" }),
	row({ id: "work-alpha-Task001", title: "Write tests", kind: "task", stage: "in_build", partOf: FEAT }),
	row({ id: "work-alpha-Feat002", title: "Second feature", kind: "feature", stage: "plan", partOf: INIT, dependsOn: [FEAT] }),
	row({ id: "work-alpha-Loose01", title: "Stray idea", kind: "idea", stage: "idea" }),
	row({ id: "work-alpha-Old0001", title: "Old one", kind: "feature", stage: "archived", graduated: "2026-10-03", partOf: INIT }),
];

function api(list: unknown[], requests: unknown[] = []) {
	return {
		workspaces: { list: async () => ({ items: [{ id: "alpha", name: "alpha", label: "Alpha" }], next: null }) },
		work: { list: async () => ({ items: list, next: null }), listRequests: async () => ({ requests }) },
	};
}
const q = (host: Element, id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const press = async (el: HTMLElement) => { await act(async () => { el.click(); await tick(); }); };

describe("Work table", () => {
	it("starts collapsed to the initiative groups and the Inbox, and a row's chevron opens its children", async () => {
		const m = await mountView(<WorkPage />, { hash: "#/work", api: api(items()) });
		assert.ok(q(m.host, `work-row-${INIT}`));
		assert.equal(q(m.host, `work-row-${FEAT}`), null);
		assert.ok(q(m.host, "work-row-no-initiative"), "the Inbox group sits below the initiatives");
		await press(q(m.host, `work-toggle-${INIT}`)!);
		assert.ok(q(m.host, `work-row-${FEAT}`));
		assert.equal(q(m.host, `work-open-${FEAT}`)!.getAttribute("href"), `#/work?id=${FEAT}`);
		assert.ok(q(m.host, `work-lane-${FEAT}-work-alpha-Feat002`), "a dependency between siblings is a lane in the gutter");
	});

	it("marks an item with a request waiting for the owner as awaiting approval", async () => {
		const req = { id: "r1", workId: FEAT, kind: "archive", requestedBy: { wolf: "wolf1" }, requestedAt: "2026-12-02T10:00:00.000Z", preview: null, target: null, status: "pending" };
		const m = await mountView(<WorkPage />, { hash: "#/work", api: api(items(), [req]) });
		await press(q(m.host, `work-toggle-${INIT}`)!);
		assert.equal(m.host.querySelectorAll('[data-testid="work-awaiting-approval"]').length, 1);
	});

	it("says so when the workspace has no work", async () => {
		const m = await mountView(<WorkPage />, { hash: "#/work", api: api([]) });
		assert.match(text(m.host), /No work in this workspace\./);
	});
});
