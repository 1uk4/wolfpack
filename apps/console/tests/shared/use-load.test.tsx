import { button, createSnapshotStore, memoryBackend, mountView, text, tick, unmountView } from "../helpers/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";
import { V1ClientError } from "@wolfpack/client";

const { useLoad } = await import("../../src/shared/app/use-load.ts");
const { useAction } = await import("../../src/shared/app/use-action.ts");

afterEach(unmountView);

function Probe({ fetcher }: { fetcher: () => Promise<string> }) {
	const { load } = useLoad("probe", fetcher);
	return <p>{load.status === "ready" ? `ready:${load.data}:${load.asOf ?? "live"}` : load.status === "error" ? `error:${load.message}` : load.status}</p>;
}

async function seeded() {
	const snapshots = createSnapshotStore(memoryBackend());
	await snapshots.put("https://hub.example|hub||probe", "saved", "2026-03-04T09:30:00Z");
	return snapshots;
}

describe("useLoad", () => {
	it("falls back to the saved copy when the hub does not answer (fetch error, 503)", async () => {
		for (const err of [new TypeError("Failed to fetch"), new V1ClientError("unavailable", "down", undefined, undefined, 503)]) {
			const m = await mountView(<Probe fetcher={async () => { throw err; }} />, { hash: "#/", api: {}, snapshots: await seeded() });
			assert.equal(text(m.host), "ready:saved:2026-03-04T09:30:00Z");
			unmountView();
		}
	});

	it("shows a refusal as an error and never the saved copy (401, 403, 500, 404)", async () => {
		for (const status of [401, 403, 500, 404]) {
			const m = await mountView(<Probe fetcher={async () => { throw new V1ClientError("server_error", `refused ${status}`, undefined, undefined, status); }} />, { hash: "#/", api: {}, snapshots: await seeded() });
			assert.equal(text(m.host), `error:refused ${status}`);
			unmountView();
		}
	});

	it("drops an answer that arrives after unmount (no state update, no snapshot write)", async () => {
		let release: (v: string) => void = () => {};
		const snapshots = createSnapshotStore(memoryBackend());
		const errors: unknown[] = [];
		const orig = console.error;
		console.error = (...a: unknown[]) => { errors.push(a); };
		try {
			await mountView(<Probe fetcher={() => new Promise<string>((r) => { release = r; })} />, { hash: "#/", api: {}, snapshots });
			unmountView();
			release("late");
			await tick(30);
		} finally {
			console.error = orig;
		}
		assert.equal(await snapshots.get("https://hub.example|hub||probe"), undefined);
		assert.deepEqual(errors, []);
	});
});

function ActionProbe({ onAfter, fn }: { onAfter: () => void; fn: () => Promise<unknown> }) {
	const { busy, notice, run } = useAction(onAfter);
	return (
		<div>
			<button type="button" onClick={() => run("done", fn)}>go</button>
			<p>{busy ? "busy" : "idle"}|{notice?.text ?? ""}</p>
		</div>
	);
}

describe("useAction", () => {
	it("a function that throws at once clears busy and shows the refusal", async () => {
		const m = await mountView(<ActionProbe onAfter={() => {}} fn={() => { throw new Error("sync boom"); }} />, { hash: "#/", api: {} });
		await act(async () => { button(m.host, /go/)!.click(); await tick(); });
		assert.match(text(m.host), /idle\|sync boom/);
	});

	it("reloads the view after a stale-state refusal (conflict, precondition_failed)", async () => {
		let reloads = 0;
		for (const code of ["conflict", "precondition_failed"] as const) {
			const m = await mountView(<ActionProbe onAfter={() => { reloads++; }} fn={async () => { throw new V1ClientError(code, "stale", undefined, undefined, 409); }} />, { hash: "#/", api: {} });
			await act(async () => { button(m.host, /go/)!.click(); await tick(); });
			unmountView();
		}
		assert.equal(reloads, 2);
	});
});
