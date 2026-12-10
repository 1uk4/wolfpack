import { act, useState } from "react";
import { mountView, tick, unmountView } from "../helpers/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { CORE_SYSTEM_MAPS } from "@wolfpack/protocol";

const { Flow } = await import("../../src/systems/settings/views/how-it-works.tsx");
afterEach(unmountView);

let pick: (i: number) => void = () => {};
function Switch() {
	const [i, set] = useState(0);
	pick = set;
	return <Flow map={CORE_SYSTEM_MAPS[i]!} ids={null} onOpen={() => {}} />;
}

it("draws every core map, switching from a bigger map to a smaller one, without throwing", async () => {
	const { host } = await mountView(<Switch />, { hash: "#/settings?page=how", api: {} });
	for (let i = 0; i < CORE_SYSTEM_MAPS.length; i++) {
		await act(async () => { pick(i); });
		for (let k = 0; k < 100 && host.querySelectorAll("path[marker-end]").length === 0; k++) await act(async () => { await tick(30, { settle: false }); });
		assert.equal(host.querySelectorAll("path[marker-end]").length, CORE_SYSTEM_MAPS[i]!.edges.length, CORE_SYSTEM_MAPS[i]!.id);
	}
});
