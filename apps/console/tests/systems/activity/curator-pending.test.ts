/** The Memory tab's curator count: one read of the queue, then moved by the live events instead of polled. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ActivityEvent } from "@wolfpack/protocol";
import { curatorPending } from "../../../src/systems/activity/model/curator-pending.ts";

const at = (verb: string, when: number) => ({ event: { v: 1, id: `${verb}${when}`, pack: "p", ts: when, ttlMs: 1, actor: { kind: "wolf", wolf: "w" }, verb } as ActivityEvent, at: when });

describe("curator pending count", () => {
	it("starts from the queue read, adds promotes and subtracts curate-done that came after the read, and never goes below 0", () => {
		const mem = [at("memory-promote", 50), at("memory-promote", 150), at("curate-done", 160), at("memory-observe", 170)];
		assert.equal(curatorPending(3, 100, mem), 3); // +1 promote, -1 done after the read; the promote at 50 is already in the queue read
		assert.equal(curatorPending(0, 100, [at("curate-done", 120), at("curate-done", 130)]), 0);
	});
});
