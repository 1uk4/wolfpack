/** Seam: systems/thread FeatureProgressPanel (TH-03.19, .20): the open strip draws the feature's graph with statuses and the bound task lit. */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

const { FeatureProgressPanel } = await import("../../../src/systems/thread/views/FeatureProgress.tsx");
const { featureGraphOf } = await import("../../../src/systems/thread/model/feature-progress.ts");

const kid = (id: string, stage: string, dependsOn: string[] = []) => ({ id, title: `Task ${id}`, kind: "task", stage, dependsOn });
const feature = { id: "F", kind: "feature", title: "Feat", stage: "in_build", plan: "", record: "", children: [kid("a", "shipped"), kid("b", "in_build", ["a"])] };
const task = { id: "b", kind: "task", title: "Task b", stage: "in_build", plan: "", record: "", partOf: "F" };

describe("FeatureProgressPanel", () => {
	it("draws a node per task, the bound one highlighted", () => {
		const html = renderToStaticMarkup(<FeatureProgressPanel model={featureGraphOf(task as never, feature as never)!} />);
		assert.equal((html.match(/data-testid="graph-node"/g) ?? []).length, 2);
		assert.match(html, /data-node-id="b"[^>]*data-highlight="true"/);
		assert.match(html, /data-node-id="a"[^>]*data-highlight="false"/);
		assert.doesNotMatch(html, /bound to the feature/);
	});
	it("a thread bound to the feature itself says so and lights no node", () => {
		const html = renderToStaticMarkup(<FeatureProgressPanel model={featureGraphOf(feature as never, feature as never)!} />);
		assert.match(html, /bound to the feature/);
		assert.doesNotMatch(html, /data-highlight="true"/);
	});
});
