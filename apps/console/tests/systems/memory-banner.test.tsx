/** Seam: the Memory page's off banner reads once: the title, then the reason without its own "memory is off:" prefix (the hub sends the reason already prefixed). */
import { mountView, unmountView } from "../helpers/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

const { MemoryPage } = await import("../../src/systems/memory/views/index.tsx");

afterEach(unmountView);

describe("Memory off banner", () => {
	it("does not repeat the 'memory is off' prefix in the reason", async () => {
		const reason = "memory is off: the memory extension is not loaded (add `memory` to extensions in wolf.yaml)";
		const api = {
			wolves: { list: async () => ({ items: [{ name: "wolf1", status: "running" }], next: null }) },
			memory: { status: async () => ({ state: "off", reason }) },
		};
		const m = await mountView(<MemoryPage />, { hash: "#/memory?wolf=wolf1", api });
		const alert = m.host.querySelector('[role="alert"]');
		assert.equal(alert?.textContent, "Memory is off: the memory extension is not loaded (add `memory` to extensions in wolf.yaml)");
	});
});
