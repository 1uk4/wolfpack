/** Picking a thread in the sidebar tree attaches the floating chat to it (work-wolfpack-e1i205d). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { attachRefForHref } from "../../../components/chat-bar/chat-bar-io.ts";

describe("attachRefForHref", () => {
	it("maps a thread page href to the thread's attach ref, resolving the id from the wolf's list", () => {
		const threads = [{ id: "alpha/home" }, { id: "alpha/feat-b" }];
		assert.deepEqual(attachRefForHref("/wolf/alpha/thread/feat-b", threads), { wolf: "alpha", threadId: "alpha/feat-b", slug: "feat-b" });
	});

	it("falls back to wolf/slug when the list has not loaded, and is null for a non-thread href", () => {
		assert.deepEqual(attachRefForHref("/wolf/alpha/thread/x", []), { wolf: "alpha", threadId: "alpha/x", slug: "x" });
		assert.equal(attachRefForHref("/graph", []), null);
	});
});
