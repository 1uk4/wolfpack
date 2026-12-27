/** The KB rows name their topic and what the curator did with it; the join key is the den topic id. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Decision } from "./kb-decisions.ts";
import { outcomeFor, outcomeText, promoteLine, topicTitle, WAITING_TEXT } from "../../systems/activity/model/memory-outcome.ts";

const done = (id: string, ref: string, data: object, target: object | undefined = { kind: "kb-entry", id: "kb-acme-x1", domain: "acme" }) =>
  ({ id, source: "activity", ts: 5, verb: "curate-done", target, data: { ref, topicIds: [ref], ...data } }) as never;
const promote = (data: object) =>
  ({ id: "p", source: "activity", ts: 4, verb: "memory-promote", target: { kind: "domain", id: "acme" }, domain: "acme", data }) as never;

describe("topicTitle", () => {
  it("makes a sentence from a den topic slug", () => assert.equal(topicTitle("release-procedure-and-deploy"), "Release procedure and deploy"));
});

describe("promoteLine", () => {
  it("shows the topic title, 'N topics' for several with the titles on hover, and the work title for graduation and work variants", () => {
    assert.deepEqual(promoteLine(promote({ ref: "c1", topicIds: ["release-procedure"] }), undefined), {
      text: "Release procedure",
      title: "Release procedure",
    });
    assert.deepEqual(promoteLine(promote({ ref: "c1", topicIds: ["a-b", "c-d"] }), undefined), { text: "2 topics", title: "A b, C d" });
    assert.equal(promoteLine(promote({ kind: "graduation", workItem: "work-acme-Q1", ref: "c", topicIds: ["t"] }), "Ship it").text, "Ship it · graduation");
    assert.equal(promoteLine(promote({ kind: "work", workItem: "work-acme-Q1", ref: "c" }), "Ship it").text, "Ship it · work record");
  });
});

describe("outcomeFor", () => {
  const promoted = promote({ ref: "c1", topicIds: ["t-one"] });
  it("joins promote to curate-done by den topic id and says what happened", () => {
    const rows = [done("d1", "other", { outcome: "parked" }), done("d2", "t-one", { outcome: "merge", sectionTitle: "Deploys" })];
    const o = outcomeFor(promoted, rows);
    assert.deepEqual(o, { lead: "merged into", entryId: "kb-acme-x1", section: "Deploys" });
    assert.equal(outcomeText(o!, "Release guide"), "merged into Release guide · Deploys");
  });
  it("says new entry for a create, shows parked, rejected and unknown outcomes as they are, falls back to the entry id", () => {
    assert.equal(outcomeText(outcomeFor(promoted, [done("d", "t-one", { outcome: "create", sectionTitle: "Ops" })])!, undefined), "new entry kb-acme-x1 · Ops");
    assert.equal(outcomeText(outcomeFor(promoted, [done("d", "t-one", { outcome: "parked" }, undefined)])!, undefined), "parked");
    assert.equal(outcomeText(outcomeFor(promoted, [done("d", "t-one", { outcome: "rejected" }, undefined)])!, undefined), "rejected");
    assert.equal(outcomeText(outcomeFor(promoted, [done("d", "t-one", { outcome: "weird" }, undefined)])!, undefined), "weird");
  });
  it("is undefined while no curate-done matches", () => {
    assert.equal(outcomeFor(promoted, [done("d", "zzz", { outcome: "merge" })]), undefined);
    assert.equal(WAITING_TEXT, "waiting for the curator");
  });
});

describe("outcomeFor with hub decisions", () => {
  const mine = {
    id: "p",
    source: "activity",
    ts: 4,
    verb: "memory-promote",
    actor: { kind: "wolf", wolf: "alpha" },
    domain: "acme",
    data: { ref: "c", topicIds: ["topic-a"] },
  } as never;
  const dec = (denTopicId: string, outcome: string, extra: object = {}) => ({ from: "alpha", denTopicId, outcome, ...extra }) as unknown as Decision;
  it("resolves a promote from the decision of the same wolf and topic, with the entry title and the router's reason", () => {
    const o = outcomeFor(
      mine,
      [],
      [
        dec("topic-a", "merge", { entryId: "kb-acme-y", title: "Deploys", routing: { subject: { reason: "same subject" } } }),
        { ...dec("topic-a", "create", { entryId: "kb-acme-z", title: "Other" }), from: "beta" },
      ],
    );
    assert.equal(outcomeText(o!, undefined), "merged into Deploys");
    assert.equal(o!.reason, "same subject");
  });
  it("reads a split topic as one outcome per part, and titles a split id by the part before the tilde", () => {
    const o = outcomeFor(
      mine,
      [],
      [
        dec("topic-a~part-two", "merge", { entryId: "kb-acme-y", title: "Y" }),
        dec("topic-a~part-one", "create", { entryId: "kb-acme-x", title: "X" }),
        dec("topic-ab", "create", { entryId: "kb-acme-q", title: "Q" }),
      ],
    );
    assert.equal(outcomeText(o!, undefined), "split in 2: merged into Y · new entry X");
    assert.equal(topicTitle("console-design~console-polish"), "Console design");
  });
  it("shows an unfiled decision as its outcome word and falls back to curate-done when no decision matches", () => {
    assert.equal(outcomeText(outcomeFor(mine, [], [dec("topic-a", "parked")])!, undefined), "parked");
    assert.equal(outcomeText(outcomeFor(mine, [done("d", "topic-a", { outcome: "create" })], [dec("other", "merge")])!, undefined), "new entry kb-acme-x1");
  });
});
