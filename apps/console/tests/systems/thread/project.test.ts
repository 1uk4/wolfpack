/** Seam: src/systems/thread/model projectMessages (pure): a ThreadView (SDK thread model) against literal view messages. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { emptyThreadView, type ThreadView } from "../../../src/systems/thread/model/index.ts";
import { ATTACHMENTS_PART, THREAD_COMPACTION_PART } from "../../../src/systems/thread/model/view-types.ts";
import { projectMessages } from "../../../src/systems/thread/model/project.ts";

const at = "2026-12-03T10:00:00.000Z";
const view = (over: Partial<ThreadView>): ThreadView => ({ ...emptyThreadView, ...over });
const assistant = (over: Record<string, unknown>) => ({ id: "a1", role: "assistant", text: "", at, ...over }) as never;

describe("projectMessages: tool state", () => {
	const states: Array<[string, Record<string, unknown>, boolean, string, string?]> = [
		["no result, settled turn", {}, false, "input-available"],
		["no result, live turn", {}, true, "input-streaming"],
		["result", { result: "ok" }, false, "output-available"],
		["error result", { result: "boom", isError: true }, false, "output-error", "boom"],
	];
	for (const [name, tool, live, state, errorText] of states) {
		it(`${name} is ${state}`, () => {
			const call = { callId: "c1", name: "bash", args: { command: "ls" }, ...tool };
			const v = live
				? view({ live: { turnId: "t1", text: "", thinking: "", tools: [call] } as never })
				: view({ messages: [assistant({ tools: [call] })] });
			const parts = projectMessages(v).at(-1)!.parts.filter((p) => p.type === "tool-bash");
			assert.equal(parts.length, 1);
			assert.equal(parts[0]!.state, state);
			assert.equal(parts[0]!.toolCallId, "c1");
			assert.deepEqual(parts[0]!.input, { command: "ls" });
			assert.equal(parts[0]!.errorText, errorText);
		});
	}
});

describe("projectMessages: assistant text", () => {
	it("splits text at each tool's textOffset and puts tools without an offset last", () => {
		const m = assistant({
			text: "Binding it.\n\nDone.",
			tools: [
				{ callId: "c2", name: "task_bind", args: {}, result: "bound", textOffset: 11 },
				{ callId: "c1", name: "bash", args: {}, result: "x", textOffset: 0 },
				{ callId: "c3", name: "read", args: {} },
			],
		});
		const parts = projectMessages(view({ messages: [m] }))[0]!.parts;
		assert.deepEqual(
			parts.map((p) => [p.type, p.id ?? p.toolCallId, p.text]),
			[
				["tool-bash", "c1", undefined],
				["text", "a1-t0", "Binding it."],
				["tool-task_bind", "c2", undefined],
				["text", "a1-t1", "\n\nDone."],
				["tool-read", "c3", undefined],
			],
		);
	});

	it("keeps messages separate and draws nothing for an empty one", () => {
		const v = view({ messages: [assistant({ id: "a1", text: "one" }), assistant({ id: "a2", text: "two" }), assistant({ id: "a3", text: "" })] });
		assert.deepEqual(projectMessages(v).map((m) => m.id), ["a1", "a2"]);
	});
});

describe("projectMessages: user messages", () => {
	it("strips the attached-image lines and adds an attachments part", () => {
		const attachments = [{ id: "att1", name: "p.png", mimeType: "image/png", size: 3 }];
		const m = { id: "u1", role: "user", text: "look at this\n[Attached image: /tmp/p.png]", at, attachments } as never;
		const parts = projectMessages(view({ messages: [m] }))[0]!.parts;
		assert.deepEqual(parts.map((p) => [p.type, p.text]), [["text", "look at this"], [ATTACHMENTS_PART, undefined]]);
		assert.deepEqual(parts[1]!.data, attachments);
	});

	it("keeps the text of a user message without attachments verbatim", () => {
		const m = { id: "u1", role: "user", text: "[Attached image: x] literal", at } as never;
		assert.equal(projectMessages(view({ messages: [m] }))[0]!.parts[0]!.text, "[Attached image: x] literal");
	});

	it("turns a compaction marker into a compaction part", () => {
		const m = assistant({ id: "k1", compaction: { summary: "we did X", reason: "manual" } });
		const parts = projectMessages(view({ messages: [m] }))[0]!.parts;
		assert.deepEqual(parts.map((p) => p.type), [THREAD_COMPACTION_PART]);
		assert.deepEqual(parts[0]!.data, { summary: "we did X", reason: "manual" });
	});
});

describe("projectMessages: the live turn", () => {
	it("is the last message, id live-<turnId>, reasoning first and flagged streaming", () => {
		const v = view({
			messages: [assistant({ text: "earlier" })],
			live: { turnId: "t9", text: "partial", thinking: "hmm", tools: [] },
		});
		const live = projectMessages(v).at(-1)!;
		assert.equal(live.id, "live-t9");
		assert.equal(live.role, "assistant");
		assert.deepEqual(live.parts.map((p) => [p.type, p.text, p.streaming]), [["reasoning", "hmm", true], ["text", "partial", undefined]]);
	});

	it("is drawn even before any text or thinking has arrived", () => {
		const live = projectMessages(view({ live: { turnId: "t9", text: "", thinking: "", tools: [] } })).at(-1)!;
		assert.deepEqual(live.parts.map((p) => [p.type, p.streaming]), [["reasoning", true]]);
	});
});
