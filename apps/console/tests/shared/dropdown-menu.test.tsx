import { mountView, tick, unmountView } from "../helpers/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";

const { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } = await import("../../src/shared/ui/dropdown-menu.tsx");

afterEach(unmountView);

const key = (el: Element, k: string) => { const e = new (globalThis as any).window.Event("keydown", { bubbles: true, cancelable: true }); Object.assign(e, { key: k }); el.dispatchEvent(e); };

describe("dropdown menu primitive", () => {
	it("opens in a portal outside the pane that holds the trigger, and closes on choice", async () => {
		let picked = 0;
		const m = await mountView(
			<DropdownMenu>
				<DropdownMenuTrigger data-testid="t">Menu</DropdownMenuTrigger>
				<DropdownMenuContent><DropdownMenuItem onSelect={() => { picked++; }}>One</DropdownMenuItem></DropdownMenuContent>
			</DropdownMenu>,
			{ hash: "#/", api: {} },
		);
		await act(async () => { key(m.host.querySelector('[data-testid="t"]')!, "Enter"); await tick(); });
		const menu = document.body.querySelector('[role="menu"]') as HTMLElement;
		assert.ok(menu, "menu rendered");
		assert.equal(m.host.contains(menu), false);
		const item = menu.querySelector('[role="menuitem"]') as HTMLElement;
		assert.equal(item.textContent, "One");
		await act(async () => { item.click(); await tick(); });
		assert.equal(picked, 1);
		assert.equal(document.body.querySelector('[role="menu"]'), null);
	});
});
