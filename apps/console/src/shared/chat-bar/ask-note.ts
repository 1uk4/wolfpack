// The open questionnaire's note, shared between the sheet (Thread system) and the bar's composer in note mode (TH-14.49, .91).
// Shell code can't import systems, so the sheet publishes its note here while it is expanded; the bar reads and writes the same value.
import { useSyncExternalStore } from "react";

const notes = new Map<string, string>();
const subs = new Set<() => void>();
const keyOf = (threadId: string, callId: string) => `${threadId}\u0000${callId}`;
const emit = () => subs.forEach((f) => f());

/** The sheet is open for this card (note mode starts); `note` seeds the value. */
export function openAskNote(threadId: string, callId: string, note: string): void {
	notes.set(keyOf(threadId, callId), note);
	emit();
}
/** The sheet is closed (put away, answered, unmounted): the bar's composer is a normal one again. */
export function closeAskNote(threadId: string, callId: string): void {
	inline.delete(keyOf(threadId, callId));
	if (notes.delete(keyOf(threadId, callId))) emit();
}
export function setAskNote(threadId: string, callId: string, note: string): void {
	const k = keyOf(threadId, callId);
	if (!notes.has(k) || notes.get(k) === note) return;
	notes.set(k, note);
	emit();
}
export const getAskNote = (threadId: string, callId: string): string | undefined => notes.get(keyOf(threadId, callId));
export function subscribeAskNote(fn: () => void): () => void {
	subs.add(fn);
	return () => void subs.delete(fn);
}
/** Where a file dropped on the thread page belongs while an ask is open (TH-01.29). */
export function askDropState(threadId: string): { inlineAnswer: boolean; note: boolean } {
	const own = (k: string) => k.startsWith(`${threadId}\u0000`);
	return { inlineAnswer: [...inline].some(own), note: [...notes.keys()].some(own) };
}
/** An ask sheet of this thread is open (expanded): it covers the dock. */
export function useAskSheetOpen(threadId: string): boolean {
	return useSyncExternalStore(subscribeAskNote, () => askDropState(threadId).note, () => false);
}
const inline = new Set<string>();
/** The sheet's inline answer composer is open (a reply bound to one question) for this card. */
export function setAskInline(threadId: string, callId: string, open: boolean): void {
	if (open) inline.add(keyOf(threadId, callId));
	else inline.delete(keyOf(threadId, callId));
}
const refusals = new Map<string, number>();
/** A drop landed on the sheet (inline answer or note): the sheet can't take images yet and says so. */
export function refuseAskDrop(threadId: string): void {
	refusals.set(threadId, (refusals.get(threadId) ?? 0) + 1);
	emit();
}
/** How many drops the sheet of this thread has refused (changes on each one). */
export function useAskDropRefusals(threadId: string): number {
	return useSyncExternalStore(subscribeAskNote, () => refusals.get(threadId) ?? 0, () => 0);
}
/** The first of these cards whose sheet is open (note mode), else null. The snapshot is a string, so it stays stable between renders. */
export function useOpenAskCard(cards: readonly { threadId: string; callId: string }[]): { threadId: string; callId: string } | null {
	const hit = useSyncExternalStore(
		subscribeAskNote,
		() => cards.find((c) => notes.has(keyOf(c.threadId, c.callId))) ? keyOf(cards.find((c) => notes.has(keyOf(c.threadId, c.callId)))!.threadId, cards.find((c) => notes.has(keyOf(c.threadId, c.callId)))!.callId) : "",
		() => "",
	);
	if (!hit) return null;
	const [threadId = "", callId = ""] = hit.split("\u0000");
	return { threadId, callId };
}
/** The note of this card while its sheet is open, else undefined. */
export function useAskNote(threadId: string, callId: string): string | undefined {
	return useSyncExternalStore(subscribeAskNote, () => getAskNote(threadId, callId), () => undefined);
}

const inlineSinks = new Map<string, (files: File[]) => void>();
/** The open inline answer box takes dropped files (null when it closes). */
export function setAskInlineSink(threadId: string, fn: ((files: File[]) => void) | null): void {
	if (fn) inlineSinks.set(threadId, fn);
	else inlineSinks.delete(threadId);
}
/** The open inline answer box of this thread's file handler, if one is open. */
export const getAskInlineSink = (threadId: string): ((files: File[]) => void) | undefined => inlineSinks.get(threadId);
