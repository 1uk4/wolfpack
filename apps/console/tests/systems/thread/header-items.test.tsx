/** Seam: the header items (TH-01.13): the turn timer. */
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { mountView, text, unmountView } from "../../helpers/mount-view.tsx";

const { TurnTimer } = await import("../../../src/systems/thread/views/HeaderItems.tsx");
afterEach(() => unmountView());

const ctxOf = (thread: object, status = "ready") => ({ snapshot: { thread, status } }) as never;

describe("header items", () => {
	it("counts the running turn from the server start, and is empty when idle", async () => {
		const start = new Date(Date.now() - 65_000).toISOString();
		const a = await mountView(<TurnTimer ctx={ctxOf({ turnStartedAt: start }, "streaming")} />, { hash: "#/", api: {} });
		assert.match(text(a.host.querySelector("[data-testid=turn-timer]")!), /^1m 0\ds$/);
		unmountView();
		const b = await mountView(<TurnTimer ctx={ctxOf({ turnStartedAt: start }, "ready")} />, { hash: "#/", api: {} });
		assert.equal(b.host.querySelector("[data-testid=turn-timer]"), null);
	});
});
