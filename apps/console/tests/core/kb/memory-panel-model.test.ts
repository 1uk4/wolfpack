import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	FEED_CAP, PROMOTE_IDLE, latestOnly, focusRefetchDue, actionBlock, feedItemOf, pushFeed, refreshPlan, settlePromotePost, applyPromoteEvent, bannerOf, destinationLabel, parentToFetch, parseOpen, parseView, serializeView, MEMORY_PANEL_VIEW_KEY, parseSection, serializeSection, MEMORY_PANEL_SECTION_KEY, poolSummary, triggerText,
	bindOffered, promoteBusy, promoteLine, recordStale, recordView, serializeOpen, groupObservations, blockedLabel, buildMemoryTreeRows, consolidateMessage, reconcilePromote, consolidateAnswerState, consolidateLine, consolidateBusy, applyConsolidateEvent, reconcileConsolidate, consolidatePolling, CONSOLIDATE_IDLE, type MemoryEventFrame, type MemoryStatus, type WorkRecordResponse,
} from "../../../src/core/index.ts";

const base = { wolf: "w", timestamp: "2026-10-26T00:00:00Z", domain: "d" };
const obs = (threadId: string | undefined, target: unknown, summary = "s"): MemoryEventFrame =>
	({ ...base, type: "observation_captured", count: 1, summary, ...(threadId ? { threadId } : {}), target }) as MemoryEventFrame;
const st = (state: MemoryStatus["state"]): MemoryStatus => ({ state, reason: "why", pool: null, sessionTopics: [], denTopics: [], lastPromote: null });
const rec = (o: Partial<WorkRecordResponse>): WorkRecordResponse => ({ id: "a", title: "A", kind: "task", stage: "plan", plan: "", record: "", ...o });

import { pendingWarning, workApiWarning, nestGroups, type ObservationGroup } from "../../../src/shared/kb/memory-panel-model.ts";

describe("nestGroups", () => {
	const g = (key: string, count: number): ObservationGroup => ({ key, kind: "work", count, latest: "2026-11-01" });
	it("puts tasks under their feature (header even without own observations); unknown parents stay top-level", () => {
		const info = {
			t1: { title: "T1", partOf: "f1" }, t2: { title: "T2", partOf: "f1" }, solo: { title: "Solo" },
			f1: { title: "Feature one" }, orphan: { title: "O", partOf: "gone" },
			t3: { title: "T3", partOf: "f2" }, f2: { title: "Feature two", stage: "archived" },
		};
		const nodes = nestGroups([g("t1", 2), g("solo", 1), g("t2", 3), g("orphan", 4), g("f1", 5), g("t3", 1)], info);
		assert.deepEqual(nodes.map((n) => [n.key, n.header, n.total, n.own?.count, n.children.map((c) => c.key)]), [
			["f1", true, 10, 5, ["t1", "t2"]],
			["solo", false, 1, 1, []],
			["orphan", false, 4, 4, []],
			["f2", true, 1, undefined, ["t3"]],
		]);
	});
});

describe("Work API section warning", () => {
	it("one section-level line when the response is blocked on the Work API, nothing otherwise", () => {
		assert.equal(workApiWarning("work-api-unavailable"), "Work API not reachable right now; notes are kept and will be written when it is back");
		assert.equal(workApiWarning(undefined), null);
	});
});

describe("pending warning wording", () => {
	it("says the oldest observation has waited, not that all have", () => {
		assert.equal(pendingWarning({ count: 3, oldestAgeMs: 30 * 3_600_000 }), "3 observation(s) are waiting to be folded into a Record; the oldest has waited over 30 h");
		assert.equal(pendingWarning({ count: 3, oldestAgeMs: 3_600_000 }), null);
		assert.equal(pendingWarning(undefined), null);
	});
});

describe("memory panel model", () => {
	it("bindOffered: shown for another live task; hidden for the bound item, a feature, an archived item, a container, and without a slug", () => {
		const t = rec({ id: "t" });
		assert.equal(bindOffered(t, "other", true), true);
		assert.equal(bindOffered(t, "t", true), false);
		assert.equal(bindOffered(rec({ id: "f", kind: "feature" }), "other", true), false);
		assert.equal(bindOffered(rec({ id: "x", archived: true }), "other", true), false);
		assert.equal(bindOffered(rec({ id: "c", container: true }), "other", true), false);
		assert.equal(bindOffered(t, "other", false), false);
		assert.equal(bindOffered(null, "other", true), false);
	});
	it("open flag persists, default open", () => {
		assert.equal(parseOpen(null), true);
		assert.equal(parseOpen(serializeOpen(false)), false);
		assert.equal(parseOpen(serializeOpen(true)), true);
	});
	it("section toggle persists per browser: defaults to observations, round-trips topics, junk reads as observations", () => {
		assert.equal(MEMORY_PANEL_SECTION_KEY, "memory-panel-section");
		assert.equal(parseSection(null), "observations");
		assert.equal(parseSection("junk"), "observations");
		assert.equal(parseSection(serializeSection("topics")), "topics");
		assert.equal(parseSection(serializeSection("observations")), "observations");
	});
	it("view key helper: defaults to item, round-trips both, reads the legacy record and the retired graph as item", () => {
		assert.equal(MEMORY_PANEL_VIEW_KEY, "wolfpack.memory-panel.view.v1");
		assert.equal(parseView(null), "item");
		assert.equal(parseView("junk"), "item");
		assert.equal(parseView(serializeView("feed")), "feed");
		assert.equal(parseView(serializeView("item")), "item");
		assert.equal(parseView("graph"), "item");
		assert.equal(parseView("record"), "item");
	});
	it("view persistence: chosen view survives a serialize/parse round-trip through storage-shaped strings", () => {
		for (const v of ["item", "feed"] as const) assert.equal(parseView(serializeView(v)), v);
		assert.equal(parseView(undefined), "item");
	});
	it("latestOnly: a stale (earlier-started) response is never current", () => {
		const g = latestOnly();
		const first = g.start();
		const second = g.start(); // the user clicked another task before the first fetch returned
		assert.equal(g.isCurrent(first), false);
		assert.equal(g.isCurrent(second), true);
		g.start(); // selection cleared
		assert.equal(g.isCurrent(second), false);
	});
	it("focusRefetchDue: visible only, at most once per 5s", () => {
		assert.equal(focusRefetchDue(false, 100_000, 0), false);
		assert.equal(focusRefetchDue(true, 100_000, 0), true);
		assert.equal(focusRefetchDue(true, 103_000, 100_000), false);
		assert.equal(focusRefetchDue(true, 105_000, 100_000), true);
	});
	it("banner only for off/inert, none for live or sandbox", () => {
		assert.equal(bannerOf(st("live")), null);
		assert.equal(bannerOf(st("off"))?.reason, "why");
		assert.equal(bannerOf(st("inert"))?.tone, "inert");
		assert.equal(bannerOf(st("sandbox")), null);
	});
	it("poolSummary clamps and reads as compact pool of cap", () => {
		const p = poolSummary({ count: 2, tokens: 3000, consolidateAtTokens: 2000, poolTarget: 500, trigger: "hybrid" });
		assert.equal(p?.fill, 1);
		assert.equal(p?.observationsText, "2 observations");
		assert.equal(p?.tokensText, "3k of 2k · consolidates when full");
		assert.equal(poolSummary({ count: 9, tokens: 8600, consolidateAtTokens: 40000, poolTarget: 0, trigger: "hybrid" })?.tokensText, "8.6k of 40k · consolidates when full");
		assert.equal(poolSummary({ count: 1, tokens: 850, consolidateAtTokens: 20000, poolTarget: 0, trigger: "hybrid" })?.tokensText, "850 of 20k · consolidates when full");
		assert.equal(poolSummary({ count: 1, tokens: 1, consolidateAtTokens: 2, poolTarget: 0, trigger: "manual" })?.observationsText, "1 observation");
		assert.equal(poolSummary(null), null);
		assert.equal(poolSummary({ count: 0, tokens: 5, consolidateAtTokens: 0, poolTarget: 0, trigger: "manual" })?.fill, 0);
	});
	it("triggerText shows the effective trigger and interval", () => {
		const base = { consolidateAtTokens: 20000 };
		assert.equal(triggerText({ ...base, trigger: "hybrid", interval: "2h" }), "hybrid: at 20,000 tokens or every 2h");
		assert.equal(triggerText({ ...base, trigger: "hybrid" }), "hybrid: at 20,000 tokens or every 4h");
		assert.equal(triggerText({ ...base, trigger: "timer", interval: "30m" }), "timer: every 30m");
		assert.equal(triggerText({ ...base, trigger: "threshold" }), "threshold: at 20,000 tokens");
		assert.equal(triggerText({ ...base, trigger: "manual" }), "manual: only on Promote");
	});
	it("destination labels", () => {
		assert.equal(destinationLabel({ kind: "den", topicId: "t1" }), "den topic t1");
		assert.equal(destinationLabel({ kind: "work", workId: "w1" }, { w1: "Item" }), "Record of Item");
		assert.equal(destinationLabel({ kind: "work", workId: "w1" }), "Record of w1");
		assert.equal(destinationLabel({ kind: "den" }), "den pool");
	});
	it("feed: thread-scoped, newest first, capped", () => {
		let n = 0;
		const add = (f: ReturnType<typeof pushFeed>, e: MemoryEventFrame) => {
			const it = feedItemOf(e, "t", `k${n++}`);
			return it ? pushFeed(f, it) : f;
		};
		let f = add([], obs("t", { kind: "den", topicId: "x" }));
		f = add(f, obs("other", { kind: "den" }));
		f = add(f, obs(undefined, { kind: "den" }));
		f = add(f, { ...base, type: "promote_started", jobId: "j", target: { kind: "den" } } as MemoryEventFrame);
		assert.equal(f.length, 1);
		f = add(f, obs("t", { kind: "work", workId: "w" }, "second"));
		assert.equal(f[0]?.summary, "second");
		assert.equal(f[0]?.destination, "Record of w");
		for (let i = 0; i < FEED_CAP + 20; i++) f = add(f, obs("t", { kind: "den" }));
		assert.equal(f.length, FEED_CAP);
	});
	it("a promote POST answer only applies while still starting", () => {
		const running = { phase: "running", jobId: "j" } as const;
		assert.deepEqual(settlePromotePost({ phase: "starting" }, running), running);
		const fin = { phase: "finished", jobId: "j", consolidated: 1, contributions: 0, pending: 0 } as const;
		assert.equal(settlePromotePost(fin, running), fin);
		assert.equal(settlePromotePost(fin, PROMOTE_IDLE), fin);
	});
	it("refreshPlan: observations refresh status; record_written refreshes the shown Record", () => {
		assert.deepEqual(refreshPlan(obs("t", { kind: "den" }), ["a"]), { status: true, record: false });
		const rw = { ...base, type: "record_written", observationCount: 1, target: { kind: "work", workId: "a" } } as MemoryEventFrame;
		assert.deepEqual(refreshPlan(rw, ["a"]), { status: false, record: true });
		assert.deepEqual(refreshPlan({ ...base, type: "sweep_started" } as MemoryEventFrame, ["a"]), { status: false, record: false });
	});
	it("promote lifecycle and busy gating", () => {
		let s = applyPromoteEvent(PROMOTE_IDLE, { ...base, type: "promote_started", jobId: "j" } as MemoryEventFrame);
		assert.equal(promoteBusy(s), true);
		assert.equal(actionBlock({ status: st("live"), promote: s, consolidating: false }), "memory_busy");
		s = applyPromoteEvent(s, { ...base, type: "promote_finished", jobId: "j", consolidated: 3, contributions: 2, pending: 1 } as MemoryEventFrame);
		assert.equal(promoteBusy(s), false);
		assert.equal(promoteLine(s), "Promote done: 2 topics sent, 1 queued");
		s = applyPromoteEvent(s, { ...base, type: "promote_failed", jobId: "k", message: "boom" } as MemoryEventFrame);
		assert.equal(promoteLine(s), "Promote failed: boom");
		assert.equal(applyPromoteEvent(s, obs("t", { kind: "den" })), s);
		assert.equal(actionBlock({ status: st("off"), promote: PROMOTE_IDLE, consolidating: false }), "inactive");
		assert.equal(actionBlock({ status: st("live"), promote: PROMOTE_IDLE, consolidating: false }), null);
	});
	it("recordStale matches work id or feature id only on record_written", () => {
		const rw = (target: unknown) => ({ ...base, type: "record_written", observationCount: 1, target }) as MemoryEventFrame;
		assert.equal(recordStale(rw({ kind: "work", workId: "a" }), ["a"]), true);
		assert.equal(recordStale(rw({ kind: "work", workId: "x", featureId: "p" }), ["a", "p"]), true);
		assert.equal(recordStale(rw({ kind: "work", workId: "x" }), ["a", null]), false);
		assert.equal(recordStale(obs("t", { kind: "work", workId: "a" }), ["a"]), false);
	});
	it("a group counts every blocked observation and says who blocks it", () => {
		const o = (id: string, extra: object) => ({ id, timestamp: "t", recordedAt: `2026-11-0${id}`, content: "c", tokenCount: 1, work: "w1", feature: "f1", ...extra });
		const blocked = { blocked: "forbidden" as const, blockedKey: "f1", assignee: "alpha" };
		const g = groupObservations([o("1", blocked), o("2", blocked), o("3", {})])[0]!;
		assert.equal(g.blockedCount, 2);
		assert.equal(g.assignee, "alpha");
		const info = { f1: { title: "Polish (November)" } };
		assert.equal(blockedLabel(g, info), "refused by the hub: assigned to alpha · waiting on Polish (November)'s Record");
		assert.equal(blockedLabel({ ...g, blockedMessage: "assigned to alpha; only alpha or the owner can change it" }, info), "refused by the hub: assigned to alpha; only alpha or the owner can change it · waiting on Polish (November)'s Record");
		assert.equal(blockedLabel({ ...g, assignee: undefined, blockedKey: g.key }, {}), "refused by the hub");
		assert.equal(blockedLabel({ ...g, blocked: "work-api-unavailable", blockedKey: g.key }, {}), "waiting for Work API");
	});
	it("the consolidate result reports pending observations and the retry time", () => {
		const r = { observationsProcessed: 4, topicsCreated: 1, topicsMerged: 2, topicsSkipped: 0, claimsSubmitted: 0, topicIds: [] };
		assert.equal(consolidateMessage({ ...r, recordsWritten: 1, observationsPending: 3 }), "Consolidated 4 observations → 1 new, 2 merged topics, 1 Record written, 3 still pending");
		assert.match(consolidateMessage({ ...r, observationsPending: 3, retryAt: Date.now() + 600_000 }), /3 still pending, retrying at \d\d:\d\d$/);
	});
	it("a consolidation job shows Consolidating… until its finished event, then the counts or the error; an old wolfd's 200 body shows the counts at once", () => {
		const counts = { observationsProcessed: 4, topicsCreated: 1, topicsMerged: 2, topicsSkipped: 0, claimsSubmitted: 0, topicIds: [] };
		const running = consolidateAnswerState({ jobId: "c1" });
		assert.equal(consolidateLine(running), "Consolidating…");
		assert.equal(consolidateBusy(running), true);
		const done = applyConsolidateEvent(running, { type: "consolidate_finished", jobId: "c1", result: counts } as MemoryEventFrame);
		assert.equal(consolidateLine(done), "Consolidated 4 observations → 1 new, 2 merged topics");
		const failed = applyConsolidateEvent(running, { type: "consolidate_finished", jobId: "c1", error: "consolidation failed" } as MemoryEventFrame);
		assert.equal(consolidateLine(failed), "Consolidate failed: consolidation failed");
		assert.equal(consolidateLine(consolidateAnswerState(counts)), "Consolidated 4 observations → 1 new, 2 merged topics");
		// mounted mid-run, then the status reports it as last
		const mid = reconcileConsolidate(CONSOLIDATE_IDLE, { ...st("live"), consolidating: { jobId: "c1" } });
		assert.equal(consolidateLine(mid), "Consolidating…");
		assert.equal(consolidateLine(reconcileConsolidate(mid, { ...st("live"), lastConsolidate: { jobId: "c1", at: "2026-12-02T10:00:00.000Z", result: "finished", counts } })), "Consolidated 4 observations → 1 new, 2 merged topics");
	});
	it("a running consolidation resets to idle when wolfd reports no job and no result for it (restarted), and polling stops", () => {
		const running = consolidateAnswerState({ jobId: "c1" });
		assert.equal(consolidatePolling(running), true);
		const after = reconcileConsolidate(running, st("live"));
		assert.deepEqual(after, CONSOLIDATE_IDLE);
		assert.equal(consolidatePolling(after), false);
		// an older result for another job does not count
		assert.deepEqual(reconcileConsolidate(running, { ...st("live"), lastConsolidate: { jobId: "c0", at: "2026-12-02T09:00:00.000Z", result: "finished" } }), CONSOLIDATE_IDLE);
		assert.equal(consolidatePolling({ phase: "finished", jobId: "c1", message: "x" }), false);
	});
	it("a promote running in wolfd shows as running on mount, and its result when it ends", () => {
		const running = { ...st("live"), promoting: { jobId: "j1" } };
		const s = reconcilePromote(PROMOTE_IDLE, running);
		assert.deepEqual(s, { phase: "running", jobId: "j1" });
		const done = { ...st("live"), lastPromote: { jobId: "j1", at: "x", result: "finished" as const, consolidated: 3, contributions: 2 } };
		assert.equal(promoteLine(reconcilePromote(s, done)), "Promote done: 2 topics sent");
		assert.equal(promoteLine({ phase: "finished", jobId: "j1", consolidated: 3, contributions: 1, pending: 0 }), "Promote done: 1 topic sent");
		assert.deepEqual(reconcilePromote(PROMOTE_IDLE, st("live")), PROMOTE_IDLE);
	});
	it("a tree response of the wrong shape gives no rows instead of throwing", () => {
		for (const bad of [{}, { features: [] }, { features: [{ id: "x" }], other: [], den: { pending: 1 } }, null]) {
			assert.deepEqual(buildMemoryTreeRows(bad as never), []);
		}
	});
	it("the tree rows nest tasks under features, order by live work then size, and end with other and den", () => {
		const rows = buildMemoryTreeRows({
			features: [
				{ id: "work-d-f1", title: "Quiet", own: { pending: 0, archived: 1 }, tasks: [] },
				{ id: "work-d-f2", title: "Busy", stage: "in_build", own: { pending: 1, archived: 0 }, tasks: [
					{ id: "work-d-t1", title: "Small", pending: 0, archived: 1 },
					{ id: "work-d-t2", title: "Big", pending: 2, archived: 3 },
				] },
			],
			other: [{ id: "work-d-x", pending: 1, archived: 0 }],
			den: { pending: 4, archived: 2 },
		});
		assert.deepEqual(rows.map((r) => [r.kind, r.id, r.pending, r.archived]), [
			["feature", "work-d-f2", 3, 4],
			["feature", "work-d-f1", 0, 1],
			["other", "work-d-x", 1, 0],
			["den", "den", 4, 2],
		]);
		const older = buildMemoryTreeRows({ features: [], other: [], den: { pending: 1 } });
		assert.deepEqual(older.map((r) => [r.kind, r.pending, r.archived]), [["den", 1, 0]]);
		const busy = rows[0]!;
		assert.equal(busy.kind === "feature" && busy.own.pending, 1);
		assert.deepEqual(busy.kind === "feature" && busy.tasks.map((t) => t.id), ["work-d-t2", "work-d-t1"]);
	});
	it("with pool stamps every level is newest first: a feature takes its newest task's stamp, unstamped rows follow busiest-first", () => {
		const tree = {
			features: [
				{ id: "f-busy-old", title: "Busy old", own: { pending: 9, archived: 0 }, tasks: [{ id: "t-busy", title: "T", pending: 1, archived: 0 }] },
				{ id: "f-new-task", title: "New via task", own: { pending: 1, archived: 0 }, tasks: [
					{ id: "t-a", title: "A", pending: 5, archived: 0 },
					{ id: "t-b", title: "B", pending: 1, archived: 0 },
				] },
				{ id: "f-unstamped", title: "No stamp", own: { pending: 2, archived: 0 }, tasks: [] },
			],
			other: [
				{ id: "x-old", pending: 9, archived: 0 },
				{ id: "x-new", pending: 1, archived: 0 },
			],
			den: { pending: 1, archived: 0 },
		};
		const latest = { "f-busy-old": "2026-11-10T08:00:00Z", "t-b": "2026-11-15T08:00:00Z", "t-a": "2026-11-12T08:00:00Z", "x-old": "2026-11-01T08:00:00Z", "x-new": "2026-11-14T08:00:00Z" };
		const rows = buildMemoryTreeRows(tree, latest);
		assert.deepEqual(rows.map((r) => r.id), ["f-new-task", "f-busy-old", "f-unstamped", "x-new", "x-old", "den"]);
		const f = rows[0]!;
		assert.deepEqual(f.kind === "feature" && f.tasks.map((t) => t.id), ["t-b", "t-a"]);
	});
	it("record falls back to the parent's when empty", () => {
		const own = rec({ partOf: "p" });
		assert.equal(parentToFetch(own), "p");
		assert.equal(parentToFetch(rec({ record: "x", partOf: "p" })), null);
		assert.equal(parentToFetch(rec({})), null);
		const v = recordView(own, rec({ id: "p", title: "P", record: "R" }));
		assert.deepEqual(v.inheritedFrom, { id: "p", title: "P" });
		assert.equal(v.record, "R");
		assert.equal(recordView(rec({ record: "mine" }), null).inheritedFrom, null);
	});
});

import { memoryActionsFor } from "../../../src/shared/kb/memory-panel-model.ts";
import type { KeyMachine } from "../../../src/shared/pack/keys-model.ts";

describe("memoryActionsFor", () => {
	const mac = (slots: KeyMachine["slots"]): KeyMachine => ({ hostId: "h1", machine: "mac", online: true, canSetKeys: true, slots });
	it("memory actions are hidden while the wolf has no key", () => {
		assert.deepEqual(memoryActionsFor({ machines: [mac([])] }), { hidden: true, note: "Add a key in Pack → Keys to use memory" });
		assert.deepEqual(memoryActionsFor({ machines: [mac([{ slot: "anthropic", present: true, source: "pack", masked: "sk-…1" }])] }), { hidden: false });
	});
	it("a failed keys request keeps the buttons", () => {
		assert.deepEqual(memoryActionsFor(null), { hidden: false });
		assert.deepEqual(memoryActionsFor({ error: "x" }), { hidden: false });
	});
});
