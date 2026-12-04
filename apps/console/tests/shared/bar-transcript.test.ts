/** Seam: src/shared/chat-bar/bar-transcript (routeTranscript): where the bar's finished dictation goes: the composer, the page's open note, else the thread's saved draft. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { routeTranscript } from "../../src/shared/chat-bar/bar-transcript.ts";
import { createDrafts } from "../../src/systems/thread/model/drafts.ts";

function store(initial: Record<string, { t: string; at: number }> = {}) {
	let saved: unknown = initial;
	const drafts = createDrafts({ read: async () => saved, write: async (v) => void (saved = v) }, { debounceMs: 0, now: () => 5 });
	return { drafts, saved: () => saved };
}
const attached = { wolf: "howler", threadId: "howler/a", slug: "a" };

describe("routeTranscript", () => {
	it("saves the words into the attached thread's draft when no composer is mounted (the orphan path), after what is already there", async () => {
		const s = store({ "howler/a": { t: "so far", at: 1 } });
		await routeTranscript("more words", { composer: null, pageNote: null, onOwn: false, attached, drafts: s.drafts });
		assert.deepEqual(s.saved(), { "howler/a": { t: "so far more words", at: 5 } });
	});

	it("hands the words to the composer when it is mounted, and to the page's open note only on the thread's own page", async () => {
		const s = store();
		const got: string[] = [];
		await routeTranscript("a", { composer: (t) => got.push(`composer:${t}`), pageNote: (t) => got.push(`note:${t}`), onOwn: true, attached, drafts: s.drafts });
		await routeTranscript("b", { composer: null, pageNote: (t) => got.push(`note:${t}`), onOwn: true, attached, drafts: s.drafts });
		await routeTranscript("c", { composer: null, pageNote: (t) => got.push(`note:${t}`), onOwn: false, attached, drafts: s.drafts });
		assert.deepEqual(got, ["composer:a", "note:b"]);
		assert.deepEqual(s.saved(), { "howler/a": { t: "c", at: 5 } });
	});
});
