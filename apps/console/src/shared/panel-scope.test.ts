import { test } from "node:test";
import assert from "node:assert/strict";
import { activityInScope, knowledgeHref, observationInScope, observationInThread } from "./panel-scope";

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

test("Open in Knowledge names the node the scope is: the thread, the wolf, or nothing for All wolves", () => {
  assert.equal(knowledgeHref("memory", { wolf: "beta", feature: "f1" }), "#/kb?tab=memory&focus=thr%3Abeta%2Ff1");
  assert.equal(knowledgeHref("activity", { wolf: "beta" }), "#/kb?tab=activity&focus=wolf%3Abeta");
  assert.equal(knowledgeHref("kb", {}), "#/kb?tab=kb");
});

test("an observation is in the thread when it names the feature or one of its child items; without a feature none is", () => {
  assert.equal(observationInThread({ feature: "f1" }, "f1", []), true);
  assert.equal(observationInThread({ work: "f1" }, "f1", []), true);
  assert.equal(observationInThread({ work: "t1" }, "f1", ["t1"]), true);
  assert.equal(observationInThread({ work: "t9" }, "f1", ["t1"]), false);
  assert.equal(observationInThread({ work: "f1" }, undefined, ["f1"]), false);
});
