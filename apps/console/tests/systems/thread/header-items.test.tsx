/** Seam: the header items (TH-01.13): the From home link and the turn timer. */
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { mountView, text, unmountView } from "../../helpers/mount-view.tsx";

const { FromHome, TurnTimer } = await import("../../../src/systems/thread/views/HeaderItems.tsx");
afterEach(() => unmountView());

const ctxOf = (thread: object, status = "ready") => ({ snapshot: { thread, status } }) as never;

describe("header items", () => {
	it("links back to the home thread that handed this one off, and shows nothing otherwise", async () => {
		const a = await mountView(<FromHome ctx={ctxOf({ openerThreadId: "alpha/home" })} />, { hash: "#/", api: {} });
		const link = a.host.querySelector("a") as HTMLAnchorElement;
		assert.equal(text(link), "From home");
		assert.match(link.getAttribute("href")!, /alpha\/home|alpha%2Fhome/);
		unmountView();
		const b = await mountView(<FromHome ctx={ctxOf({})} />, { hash: "#/", api: {} });
		assert.equal(b.host.querySelector("a"), null);
	});
	it("counts the running turn from the server start, and is empty when idle", async () => {
		const start = new Date(Date.now() - 65_000).toISOString();
		const a = await mountView(<TurnTimer ctx={ctxOf({ turnStartedAt: start }, "streaming")} />, { hash: "#/", api: {} });
		assert.match(text(a.host.querySelector("[data-testid=turn-timer]")!), /^1m 0\ds$/);
		unmountView();
		const b = await mountView(<TurnTimer ctx={ctxOf({ turnStartedAt: start }, "ready")} />, { hash: "#/", api: {} });
		assert.equal(b.host.querySelector("[data-testid=turn-timer]"), null);
	});
});
