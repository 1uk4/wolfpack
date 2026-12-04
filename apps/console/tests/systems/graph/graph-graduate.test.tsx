/** The graph pane's Graduate (WK-16.5): when a node may graduate and why not, the pane's button states, and the writes behind it. */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { featureThreadRunning, graduateState } from "../../../src/systems/graph/model/graduate.ts";
import { mutations, queries } from "../../../src/systems/graph/service.ts";

describe("graduateState", () => {
	it("a feature is ready when it has tasks and all are complete; otherwise it says what is open", () => {
		const f = { kind: "feature", stage: "in_build" };
		assert.deepEqual(graduateState(f, [{ stage: "shipped" }, { stage: "shipped" }]), { show: true, ready: true, reason: "" });
		assert.equal(graduateState(f, [{ stage: "shipped" }, { stage: "in_build" }]).reason, "1 task open");
		assert.equal(graduateState(f, []).reason, "no tasks yet");
		assert.equal(graduateState({ kind: "feature", stage: "shipped" }, null).ready, true);
	});

	it("an initiative is ready only when its features are all graduated or archived, and shows no button when its children are unknown", () => {
		const i = { kind: "initiative", stage: "in_build" };
		assert.equal(graduateState(i, [{ kind: "feature", stage: "shipped", graduated: true }, { kind: "feature", stage: "shipped", archived: true }]).ready, true);
		assert.equal(graduateState(i, [{ kind: "feature", stage: "shipped" }, { kind: "feature", stage: "shipped", graduated: true }]).reason, "1 feature not graduated");
		assert.equal(graduateState(i, null).show, false);
		assert.equal(graduateState({ ...i, standing: true }, []).show, false);
	});

	it("a loose complete task shows Graduate; one inside a feature, or an archived item, shows nothing", () => {
		assert.equal(graduateState({ kind: "task", stage: "shipped" }, null, null).ready, true);
		assert.equal(graduateState({ kind: "task", stage: "shipped" }, null, { container: false }).show, false);
		assert.equal(graduateState({ kind: "feature", stage: "shipped", archived: true }, null).show, false);
	});
});

describe("graduation writes", () => {
	it("starting a preview and confirming send the item id and the preview token, and the status read asks for the item", async () => {
		const seen: unknown[] = [];
		const api = {
			work: {
				previewGraduation: async (a: unknown) => { seen.push(["preview", a]); return {}; },
				confirmGraduation: async (a: unknown) => { seen.push(["confirm", a]); return {}; },
				graduationStatus: async (a: unknown) => { seen.push(["status", a]); return { state: "none" }; },
			},
		};
		await mutations.previewGraduation(api as never).mutationFn({ id: "work-x-AAA" });
		await mutations.confirmGraduation(api as never).mutationFn({ id: "work-x-AAA", token: "tok" });
		await queries.graduation(api as never, "work-x-AAA").queryFn({ signal: new AbortController().signal });
		assert.deepEqual(seen, [
			["preview", { path: { id: "work-x-AAA" }, body: {} }],
			["confirm", { path: { id: "work-x-AAA" }, body: { token: "tok" } }],
			["status", { path: { id: "work-x-AAA" } }],
		]);
	});
});

	it("a feature is running while its open thread is busy or has a live child thread (WK-16.6), and not for a closed or idle one", () => {
		const f = { id: "t1", kind: "feature", boundItem: "work-x-F", status: "busy" };
		assert.equal(featureThreadRunning([f], "work-x-F"), true);
		assert.equal(featureThreadRunning([{ ...f, status: "idle" }], "work-x-F"), false);
		assert.equal(featureThreadRunning([{ ...f, status: "idle" }, { id: "c", parentThreadId: "t1", state: "running" }], "work-x-F"), true);
		assert.equal(featureThreadRunning([{ ...f, closed: true }], "work-x-F"), false);
		assert.equal(featureThreadRunning([f], "work-x-OTHER"), false);
	});

	it("reads the thread list through the threads op", async () => {
		const q = queries.threads({ threads: { list: async () => ({ items: [{ id: "t1" }], next: null }) } } as never);
		assert.deepEqual(await (q.queryFn as (c: unknown) => Promise<unknown>)({}), [{ id: "t1" }]);
	});
