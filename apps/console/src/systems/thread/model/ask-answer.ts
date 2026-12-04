import type { Card, CardAnswers } from "@wolfpack/protocol";

// A settled ask is a record of what the owner said. It is never graded: no marks, no right answers.
export interface AskAnswerRecord {
	question: string;
	/** The options as shown, numbered from 1. */
	options: { index: number; label: string }[];
	/** The picked options, in display order. */
	answers: { index: number; label: string; value: string }[];
	/** Typed "Other" text. */
	other?: string;
	text?: string;
	thinking?: string;
	/** Older records carry the thinking here; `thinking` wins when both are set. */
	note?: string;
	confidence?: number;
	dismissed?: boolean;
	answeredAt?: number | string;
}

export interface AskOption { label: string; value: string; description?: string }
export interface AskDisplayInput { details?: string; options: { label: string; description?: string }[] }

const STOP_VALUES = [0, 30, 50, 70, 90, 100] as const;
/** The six values the owner can pick, lowest first. */
export const CONFIDENCE_STOPS: readonly number[] = STOP_VALUES;
/** Where a fresh slider rests: the middle stop, 50. */
export const DEFAULT_CONFIDENCE_INDEX: number = STOP_VALUES.indexOf(50);

/** Round to an integer and clamp to 0..100. Not a snap to a stop. */
export function snapConfidence(v: number): number {
	return Math.min(100, Math.max(0, Math.round(v)));
}

export function confidenceStopIndex(v: number): number {
	return CONFIDENCE_STOPS.indexOf(v);
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Trim labels, default the value to the label, drop empty labels, and refuse duplicate values (throws). */
export function normalizeAskOptions(raw: unknown): AskOption[] {
	if (!Array.isArray(raw)) return [];
	const seen = new Set<string>();
	const out: AskOption[] = [];
	for (const item of raw) {
		if (!isRecord(item) || typeof item.label !== "string") throw new Error("option needs a label");
		const label = item.label.trim();
		if (label === "") continue;
		const value = typeof item.value === "string" && item.value !== "" ? item.value : label;
		if (seen.has(value)) throw new Error(`duplicate option value: ${value}`);
		seen.add(value);
		const description = typeof item.description === "string" ? item.description.trim() : "";
		out.push(description === "" ? { label, value } : { label, value, description });
	}
	return out;
}

/** Read the display half of an ask call's arguments. Never throws; undefined when the shape is wrong. */
export function parseAskDisplayInput(raw: unknown): AskDisplayInput | undefined {
	if (!isRecord(raw)) return undefined;
	if (raw.details !== undefined && typeof raw.details !== "string") return undefined;
	let list: unknown = raw.options;
	if (typeof list === "string") {
		try { list = JSON.parse(list); } catch { list = undefined; }
	}
	let options: AskDisplayInput["options"] = [];
	if (Array.isArray(list)) {
		try {
			options = normalizeAskOptions(list).map((o) => (o.description === undefined ? { label: o.label } : { label: o.label, description: o.description }));
		} catch {
			options = [];
		}
	}
	const details = typeof raw.details === "string" ? raw.details.trim() : "";
	return details === "" ? { options } : { details, options };
}

/** The lines of a settled ask for the transcript: picked labels, then Other, then free text. */
export function askAnswerSummary(record: AskAnswerRecord): string[] {
	const picked = Array.isArray(record.answers) ? record.answers.map((a) => a.label) : [];
	return [...picked, ...(record.other ? [record.other] : []), ...(record.text ? [record.text] : [])];
}

/** What the model sees of a settled ask: only the fields that are present. */
export function compactAnswerForModel(record: AskAnswerRecord): Record<string, unknown> {
	if (record.dismissed) return { kind: "ask", dismissed: true };
	const out: Record<string, unknown> = { kind: "ask" };
	const answers: unknown = record.answers;
	if (Array.isArray(answers) && answers.length > 0) out.answers = answers.map((a: { index: number; label: string }) => ({ index: a.index, label: a.label }));
	if (record.text) out.text = record.text;
	if (record.other) out.other = record.other;
	if (typeof record.confidence === "number") out.confidence = record.confidence;
	const thinking = record.thinking || record.note;
	if (thinking) out.thinking = thinking;
	return out;
}

/**
 * A settled protocol card and its answers as the record `AnsweredCard` draws. The first single/multi field gives the options and picks,
 * the first free-text field the text, a slider named `confidence` the confidence; the question is the card title, else the first field's label.
 */
export function answerRecordFromCard(card: Card, answers: CardAnswers | undefined): AskAnswerRecord {
	const fields = card.fields as unknown as { id: string; kind: string; label?: string; options?: { label: string; value: string }[] }[];
	const got = (id: string) => (answers as Record<string, { value: unknown; other?: unknown } | undefined> | undefined)?.[id];
	const out: AskAnswerRecord = { question: card.title ?? fields[0]?.label ?? "", options: [], answers: [] };
	const pick = fields.find((f) => f.options);
	if (pick?.options) {
		out.options = pick.options.map((o, i) => ({ index: i + 1, label: o.label }));
		const a = got(pick.id);
		const values = Array.isArray(a?.value) ? (a!.value as string[]) : typeof a?.value === "string" ? [a.value] : [];
		const custom = Array.isArray(a?.other) ? (a!.other as string[]) : a?.other === true ? values : [];
		for (const v of values) {
			const at = pick.options.findIndex((o) => o.value === v);
			if (at >= 0 && !custom.includes(v)) out.answers.push({ index: at + 1, label: pick.options[at]!.label, value: v });
		}
		if (custom.length > 0) out.other = custom.join(", ");
	}
	const free = fields.find((f) => f.kind === "free-text");
	const text = free ? got(free.id)?.value : undefined;
	if (typeof text === "string" && text !== "") out.text = text;
	const conf = got("confidence")?.value;
	if (typeof conf === "number") out.confidence = conf;
	return out;
}

export function dismissedAnswer(question: string): AskAnswerRecord {
	return { question, options: [], answers: [], dismissed: true };
}
