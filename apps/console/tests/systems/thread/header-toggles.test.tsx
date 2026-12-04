/** Seam: the header toggles: the task-pin toggle (TH-01.13) and the context chip opening the side panel (TH-02.30). */
import { act } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { mountView, text, unmountView } from "../../helpers/mount-view.tsx";

const { TaskPinToggle } = await import("../../../src/systems/thread/views/HeaderItems.tsx");
const { ContextChip } = await import("../../../src/systems/thread/views/ContextChip.tsx");
const { isPanelOpen } = await import("../../../src/systems/thread/model/panel-host.ts");
afterEach(() => unmountView());

describe("header toggles", () => {
	it("hides and shows the bound task pin, and is absent without a bound task", async () => {
		const calls: boolean[] = [];
		const ctx = (boundTask: string | undefined, taskHidden: boolean) => ({ boundTask, taskHidden, setTaskHidden: (h: boolean) => calls.push(h) }) as never;
		const a = await mountView(<TaskPinToggle ctx={ctx("work-x-abc1234", false)} />, { hash: "#/", api: {} });
		const btn = a.host.querySelector("button") as HTMLButtonElement;
		assert.equal(btn.getAttribute("aria-pressed"), "true");
		await act(async () => { btn.click(); });
		assert.deepEqual(calls, [true]);
		unmountView();
		const b = await mountView(<TaskPinToggle ctx={ctx(undefined, false)} />, { hash: "#/", api: {} });
		assert.equal(b.host.querySelector("button"), null);
	});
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
