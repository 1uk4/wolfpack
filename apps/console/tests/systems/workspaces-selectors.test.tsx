/** Seam: the Workspaces page selector row (Workspace and Thread dropdowns) over the demo backend (`?demo=1`). */
import { mountView, tick, unmountView, text } from "../helpers/mount-view.tsx";
import React from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";
import { WorkspacesPage } from "../../src/systems/workspaces/views/index.tsx";

afterEach(unmountView);

const key = (el: Element, k: string) => { const e = new (globalThis as any).window.Event("keydown", { bubbles: true, cancelable: true }); Object.assign(e, { key: k }); el.dispatchEvent(e); };
const open = async (host: Element, label: string) => { await act(async () => { key(host.querySelector(`button[aria-label="${label}"]`)!, "Enter"); await tick(); }); return document.body.querySelector('[role="menu"]') as HTMLElement; };
const items = (menu: HTMLElement) => [...menu.querySelectorAll('[role="menuitem"]')].map((e) => (e.textContent ?? "").replace(/\s+/g, " ").trim());

describe("workspaces selector row", () => {
	it("has no left rail and lists instances under their machine", async () => {
		const m = await mountView(<WorkspacesPage />, { hash: "#/workspaces?instance=i-mac-wolfpack&demo=1", api: {} });
		await tick(400);
		assert.equal(m.host.querySelector('aside[aria-label="Workspaces"]'), null);
		const menu = await open(m.host, "Workspace");
		assert.match(menu.textContent ?? "", /mac-demo.*orchardjuno.*wolfpackada.*remote-1/);
		assert.match(items(menu).join("|"), /^orchardjuno\|wolfpackada\|/);
	});

	it("lists threads with sub-agents nested and base last; choosing one selects its set and writes the URL", async () => {
		const m = await mountView(<WorkspacesPage />, { hash: "#/workspaces?instance=i-mac-wolfpack&demo=1", api: {} });
		await tick(400);
		const menu = await open(m.host, "Thread");
		const rows = items(menu);
		const us = rows.findIndex((r) => r.startsWith("usage report") && !r.includes("·"));
		assert.ok(us >= 0);
		assert.match(rows[us + 1]!, /^usage report · hub counters/);
		assert.match(rows[us + 2]!, /^usage report · console tables/);
		assert.equal(rows[rows.length - 1], "base · read-only files");
		const pick = [...menu.querySelectorAll('[role="menuitem"]')][us] as HTMLElement;
		await act(async () => { pick.click(); await tick(400); });
		assert.match(window.location.hash, /thread=t-us/);
		assert.match(m.host.querySelector('button[aria-label="Thread"]')!.textContent ?? "", /usage report/);
		assert.match(text(m.host), /vs /);
	});
});
