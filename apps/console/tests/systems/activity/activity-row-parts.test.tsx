/** A row shows an icon named by its type (title and aria-label), the wolf mark, a ×N count, and fills the width. */
import "../../helpers/dom.ts";
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";

const { ActivityHistoryView } = await import("../../../src/systems/activity/views/ActivityHistoryView.tsx");
let root: Root | null = null;
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = null; document.body.innerHTML = ""; });

describe("activity row", () => {
	it("draws a typed icon, a wolf mark, a merged count, and no max-width cap", async () => {
		const mk = (id: string, ts: number) => ({ id, source: "activity", ts, verb: "memory-observe", actor: { kind: "wolf", wolf: "alpha" }, domain: "d1" });
		root = createRoot(document.body.appendChild(document.createElement("div")));
		await act(async () => root!.render(<ActivityHistoryView status="ready" rows={[mk("1", 2), mk("2", 1)] as never} onMore={() => {}} onRetry={() => {}} graphHref={(n) => `#${n}`} />));
		const rows = document.querySelectorAll('[data-testid="activity-row"]');
		assert.equal(rows.length, 1);
		const icon = rows[0]!.querySelector('[aria-label="memory-observe"]')!;
		assert.equal(icon.getAttribute("title"), "memory-observe");
		assert.ok(rows[0]!.querySelector('[data-testid="orchestrator-icon"]'));
		assert.match(rows[0]!.textContent ?? "", /×2/);
		assert.doesNotMatch(document.querySelector('[data-testid="activity-history"]')!.className, /max-w-/);
	});
});
