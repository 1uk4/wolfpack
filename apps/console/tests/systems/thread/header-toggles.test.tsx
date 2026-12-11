/** Seam: the header toggles: the context chip opening the side panel (TH-02.30). */
import { act } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { mountView, text, unmountView } from "../../helpers/mount-view.tsx";

const { ContextChip } = await import("../../../src/systems/thread/views/ContextChip.tsx");
const { isPanelOpen } = await import("../../../src/systems/thread/model/panel-host.ts");
afterEach(() => unmountView());

describe("header toggles", () => {
	it("opens and closes the side panel when the context chip is clicked", async () => {
		const context = { tokens: 1000, window: 200000, compactions: 0 } as never;
		const m = await mountView(<ContextChip context={context} turnRunning={false} busy={false} error={null} onCompact={() => {}} />, { hash: "#/", api: {} });
		const chip = m.host.querySelector("[data-testid=context-chip]") as HTMLElement;
		const before = isPanelOpen();
		await act(async () => { chip.click(); });
		assert.equal(isPanelOpen(), !before);
		await act(async () => { chip.click(); });
		assert.equal(isPanelOpen(), before);
		assert.ok(text(m.host).length > 0);
	});
});
