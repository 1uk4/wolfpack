import { test } from "node:test";
import assert from "node:assert/strict";
import { actorFilter, panelHref, activityInScope, observationInScope, scopeFromQuery, scopeLabel, scopeToQuery } from "../../src/shared/panel-scope";

test("no wolf param means All wolves; a feature without a wolf is ignored", () => {
	assert.deepEqual(scopeFromQuery(new URLSearchParams("tab=kb")), {});
	assert.deepEqual(scopeFromQuery(new URLSearchParams("feature=work-x-Abc")), {});
	assert.deepEqual(scopeFromQuery(new URLSearchParams("wolf=hal&feature=work-x-Abc")), { wolf: "hal", feature: "work-x-Abc" });
});

test("writing a scope keeps the other params and clears the scope params when widened", () => {
	const q = scopeToQuery(new URLSearchParams("tab=memory&wolf=hal&feature=f1"), { wolf: "jack" });
	assert.equal(q.toString(), "tab=memory&wolf=jack");
	assert.equal(scopeToQuery(q, {}).toString(), "tab=memory");
});

test("the chip label names the scope", () => {
	assert.equal(scopeLabel({}), "All wolves");
	assert.equal(scopeLabel({ wolf: "hal" }), "hal");
	assert.equal(scopeLabel({ wolf: "hal", feature: "f1" }, "Panel"), "hal · Panel");
	assert.equal(scopeLabel({ wolf: "hal", feature: "f1" }), "hal · f1");
});

test("activity rows stay when the target is the feature or a listed child; no feature keeps all", () => {
	const row = (id: string) => ({ target: { kind: "work-item", id } });
	assert.equal(activityInScope(row("f1"), "f1", ["t1"]), true);
	assert.equal(activityInScope(row("t1"), "f1", ["t1"]), true);
	assert.equal(activityInScope(row("t9"), "f1", ["t1"]), false);
	assert.equal(activityInScope({}, "f1", []), false);
	assert.equal(activityInScope(row("t9"), undefined, []), true);
});

test("observations match the feature by feature or work", () => {
	assert.equal(observationInScope({ feature: "f1" }, "f1"), true);
	assert.equal(observationInScope({ work: "f1" }, "f1"), true);
	assert.equal(observationInScope({ work: "t1" }, "f1"), false);
	assert.equal(observationInScope({ work: "t1" }, undefined), true);
});

test("a wolf in scope sets the actor filter and locks it; without one the typed actor stands", () => {
	assert.deepEqual(actorFilter("ranger", { wolf: "hal" }), { value: "hal", locked: true });
	assert.deepEqual(actorFilter("ranger", {}), { value: "ranger", locked: false });
	assert.deepEqual(actorFilter(undefined, undefined), { value: undefined, locked: false });
});

test("a tab switch keeps the scope and a scope change keeps the tab", () => {
	const q = new URLSearchParams("tab=memory&wolf=hal&feature=f1");
	assert.equal(panelHref("/kb", q, { tab: "activity" }), "#/kb?tab=activity&wolf=hal&feature=f1");
	assert.equal(panelHref("/kb", q, { scope: { wolf: "jack" } }), "#/kb?tab=memory&wolf=jack");
	assert.equal(panelHref("/kb", q, { scope: {} }), "#/kb?tab=memory");
});
