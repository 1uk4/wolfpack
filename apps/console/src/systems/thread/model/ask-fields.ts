// Pure rules of the ask sheet's in-place answers (ported from the old ask-reply.ts / ask-answers.ts, same behaviour).
import type { CardField, CardFieldAnswer } from "@wolfpack/protocol";
import type { CardDraft } from "./thread-cards";

type Loose = { value?: unknown; other?: unknown };
const loose = (a: CardFieldAnswer | undefined): Loose | undefined => a as unknown as Loose | undefined;

/** The short question label shown in "Replying to: …": markdown stripped (links keep their text, images go), one line, cut at 40. */
export const replyLabel = (f: { label: string }): string => {
	const t = f.label
		.replace(/!\[[^\]]*\]\((?:[^()]|\([^()]*\))*\)/g, "")
		.replace(/\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, "$1")
		.replace(/[*_`#>[\]]/g, "")
		.replace(/\s+/g, " ")
		.trim();
	return t.length > 40 ? `${t.slice(0, 39)}…` : t;
};

/** A multi answer split into its option picks and its custom entries. */
export function multiParts(a: CardFieldAnswer | undefined): { picked: string[]; custom: string[] } {
	const cur = loose(a);
	const custom = Array.isArray(cur?.other) ? (cur.other as string[]) : [];
	const picked = Array.isArray(cur?.value) ? (cur.value as string[]).filter((v) => !custom.includes(v)) : [];
	return { picked, custom };
}

/** Text still sitting in an inline composer counts as the answer: free answers with it, single picks Other, multi gains a custom entry. */
export function applyTyped(fields: readonly CardField[], draft: CardDraft, typed: Record<string, string>): CardDraft {
	let out = draft;
	for (const f of fields) {
		const text = (typed[f.id] ?? "").trim();
		if (text === "") continue;
		let a: CardFieldAnswer | undefined;
		if (f.kind === "free-text") a = { value: text };
		else if (f.kind === "single" && f.allowOther !== false) a = { value: text, other: true } as CardFieldAnswer;
		else if (f.kind === "multi" && f.allowOther === true) {
			const { picked, custom } = multiParts(draft[f.id]);
			const others = custom.includes(text) ? custom : [...custom, text];
			a = { value: [...picked, ...others], other: others } as unknown as CardFieldAnswer;
		}
		if (!a) continue;
		if (out === draft) out = { ...draft };
		out[f.id] = a;
	}
	return out;
}
