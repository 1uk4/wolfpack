import { mountView, text, tick, unmountView } from "../helpers/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";

const { WorkIdChip } = await import("../../src/shared/ui/work-id-chip.tsx");

afterEach(unmountView);

const ID = "work-alpha-Feat001";
const href = `#/work?id=${ID}`;

describe("work-id chip", () => {
	it("shows the short id, and a tap opens a card with the item's facts and an Open link to the caller's href", async () => {
		let asked = 0;
		const load = async () => { asked++; return { title: "Ship the console", kind: "feature", stage: "in_build", assignee: "wolf1" }; };
		const m = await mountView(<WorkIdChip id={ID} href={href} load={load} />, { hash: "#/", api: {} });
		assert.equal(text(m.host), "Feat001");
		assert.equal(asked, 0);
		await act(async () => { (m.host.querySelector("a") as HTMLElement).click(); await tick(); });
		assert.match(text(m.host), /Ship the console/);
		assert.match(text(m.host), /in build/);
		const open = [...m.host.querySelectorAll("a")].find((a) => a.textContent === "Open");
		assert.equal(open?.getAttribute("href"), href);
		assert.equal(asked, 1);
	});

	it("a tap outside the chip closes the open card (touch has no mouse-leave)", async () => {
		const m = await mountView(<WorkIdChip id={ID} href={href} load={async () => ({ title: "Ship the console", kind: "feature", stage: "in_build" })} />, { hash: "#/", api: {} });
		await act(async () => { (m.host.querySelector("a") as HTMLElement).click(); await tick(); });
		assert.match(text(m.host), /Ship the console/);
		await act(async () => { document.body.dispatchEvent(new (globalThis.window as unknown as { Event: typeof Event }).Event("pointerdown", { bubbles: true })); await tick(); });
		assert.doesNotMatch(text(m.host), /Ship the console/);
	});

	it("says so when the lookup fails, and renders a non-id as plain text", async () => {
		const m = await mountView(<WorkIdChip id={ID} href={href} load={async () => { throw new Error("hub down"); }} />, { hash: "#/", api: {} });
		await act(async () => { (m.host.querySelector("a") as HTMLElement).click(); await tick(); });
		assert.match(text(m.host), /Could not look this up: hub down/);
		unmountView();
		const plain = await mountView(<WorkIdChip id="work-section" href={href} load={async () => null} />, { hash: "#/", api: {} });
		assert.equal(plain.host.querySelector("a"), null);
	});
});
