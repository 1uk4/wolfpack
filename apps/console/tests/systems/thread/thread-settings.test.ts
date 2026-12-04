/** Seam: src/systems/thread/model/thread-settings (createThreadSettings): optimistic model tier and Auto-ship writes with rollback of only the touched field. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createThreadSettings } from "../../../src/systems/thread/model/thread-settings.ts";

type Patch = { tier?: "main" | "smart" | "fast"; autoShip?: boolean };
function setup(update: (p: Patch) => Promise<unknown>) {
	const sent: Patch[] = [];
	const c = createThreadSettings({ tier: "main", autoShip: false }, async (p) => { sent.push(p); return update(p); });
	return { c, sent };
}
const never = () => new Promise<never>(() => {});

describe("thread settings", () => {
	it("shows the change at once and sends exactly that patch", () => {
		const { c, sent } = setup(never);
		void c.change({ tier: "smart" });
		assert.deepEqual(c.get(), { tier: "smart", autoShip: false, error: null });
		assert.deepEqual(sent, [{ tier: "smart" }]);
	});

	it("rolls back only the field it changed when the wolf refuses, and reports the error", async () => {
		const { c } = setup(async () => { throw new Error("no such tier"); });
		await c.change({ autoShip: true });
		assert.deepEqual(c.get(), { tier: "main", autoShip: false, error: "no such tier" });
	});

	it("a failed change does not undo a later change to the other field", async () => {
		let fail!: (e: Error) => void;
		const { c } = setup((p) => (p.tier ? new Promise((_, rej) => { fail = rej; }) : Promise.resolve({})));
		const first = c.change({ tier: "fast" });
		await c.change({ autoShip: true });
		fail(new Error("refused"));
		await first;
		assert.deepEqual(c.get(), { tier: "main", autoShip: true, error: "refused" });
	});

	it("takes the server's thread back in: a stale value from the page never beats a pending change", () => {
		const { c } = setup(never);
		void c.change({ autoShip: true });
		c.adopt({ tier: "fast", autoShip: false });
		assert.deepEqual(c.get(), { tier: "fast", autoShip: true, error: null });
	});
});
