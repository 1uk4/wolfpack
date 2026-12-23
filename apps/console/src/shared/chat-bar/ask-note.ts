// The open questionnaire's note, shared between the sheet (Thread system) and the bar's composer in note mode (TH-14.49, .91).
// Shell code can't import systems, so the sheet publishes its note here while it is expanded; the bar reads and writes the same value.
import { useSyncExternalStore } from "react";
import type { Attachments } from "../../systems/thread/model/attachments";

const notes = new Map<string, string>();
const subs = new Set<() => void>();
const keyOf = (threadId: string, callId: string) => `${threadId}\u0000${callId}`;
const emit = () => subs.forEach((f) => f());
const inline = new Set<string>();
/** What the bar's send button does while the sheet is open: the old chat bar's labelled Next / Submit. */
export interface AskAction {
  label: string;
  ariaLabel: string;
  disabled: boolean;
  busy: boolean;
  /** At least one question has an answer: Send is then Submit with the note; before that it is a plain message. */ answered: boolean;
  press(): void;
}
const actions = new Map<string, AskAction>();
const inlineSinks = new Map<string, (files: File[]) => void>();

/** The sheet is open for this card (note mode starts); `note` seeds the value. */
export function openAskNote(threadId: string, callId: string, note: string): void {
  notes.set(keyOf(threadId, callId), note);
  emit();
}
/** The sheet is closed (put away, answered, unmounted): the bar's composer is a normal one again. */
export function closeAskNote(threadId: string, callId: string): void {
  if (actions.delete(keyOf(threadId, callId))) emit();
  inline.delete(keyOf(threadId, callId));
  inlineSinks.delete(keyOf(threadId, callId));
  if (docks.delete(keyOf(threadId, callId))) emit();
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
  return useSyncExternalStore(
    subscribeAskNote,
    () => askDropState(threadId).note,
    () => false,
  );
}
/** The sheet's inline answer composer is open (a reply bound to one question) for this card. */
export function setAskInline(threadId: string, callId: string, open: boolean): void {
  if (open) inline.add(keyOf(threadId, callId));
  else inline.delete(keyOf(threadId, callId));
}
const refusals = new Map<string, number>();
/** Test reset for the refusal counters. */
export function resetAskDropRefusals(): void {
  refusals.clear();
}
/** A drop landed on the sheet (inline answer or note): the sheet can't take images yet and says so. */
export function refuseAskDrop(threadId: string): void {
  refusals.set(threadId, (refusals.get(threadId) ?? 0) + 1);
  emit();
}
/** How many drops the sheet of this thread has refused (changes on each one). */
export function useAskDropRefusals(threadId: string): number {
  return useSyncExternalStore(
    subscribeAskNote,
    () => refusals.get(threadId) ?? 0,
    () => 0,
  );
}
/** The first of these cards whose sheet is open (note mode), else null. The snapshot is a string, so it stays stable between renders. */
export function useOpenAskCard(cards: readonly { threadId: string; callId: string }[]): { threadId: string; callId: string } | null {
  const hit = useSyncExternalStore(
    subscribeAskNote,
    () => {
      const c = cards.find((x) => notes.has(keyOf(x.threadId, x.callId)));
      return c ? keyOf(c.threadId, c.callId) : "";
    },
    () => "",
  );
  if (!hit) return null;
  const [threadId = "", callId = ""] = hit.split("\u0000");
  return { threadId, callId };
}
/** The note of this card while its sheet is open, else undefined. */
export function useAskNote(threadId: string, callId: string): string | undefined {
  return useSyncExternalStore(
    subscribeAskNote,
    () => getAskNote(threadId, callId),
    () => undefined,
  );
}

/** The open inline answer box of a card takes dropped files (null when it closes); keyed like the inline flag. */
export function setAskInlineSink(threadId: string, callId: string, fn: ((files: File[]) => void) | null): void {
  if (fn) inlineSinks.set(keyOf(threadId, callId), fn);
  else inlineSinks.delete(keyOf(threadId, callId));
}
/** The file handler of this thread's open inline answer box, if one is open. */
export const getAskInlineSink = (threadId: string): ((files: File[]) => void) | undefined => {
  for (const [k, fn] of inlineSinks) if (k.startsWith(`${threadId}\u0000`)) return fn;
  return undefined;
};

let barAskHost: string | null = null;
/** The thread whose paged ask the bar draws in its own frame right now (wide, expanded, on screen), else null. The thread page drops its dock sheet only for that thread. */
export function publishBarAskHost(threadId: string | null): void {
  if (barAskHost === threadId) return;
  barAskHost = threadId;
  emit();
}
export function useBarAskHost(): string | null {
  return useSyncExternalStore(
    subscribeAskNote,
    () => barAskHost,
    () => null,
  );
}

/** The open sheet publishes its Next / Submit for the bar's composer (null when it closes). */
export function setAskAction(threadId: string, callId: string, a: AskAction | null): void {
  if (a) actions.set(keyOf(threadId, callId), a);
  else actions.delete(keyOf(threadId, callId));
  emit();
}
export const getAskAction = (threadId: string, callId: string): AskAction | undefined => actions.get(keyOf(threadId, callId));
export function useAskAction(threadId: string, callId: string): AskAction | undefined {
  return useSyncExternalStore(
    subscribeAskNote,
    () => actions.get(keyOf(threadId, callId)),
    () => undefined,
  );
}

const supersededIds = new Set<string>();
/** The owner's plain message closed these questionnaires (the sheet was put away or never answered): their sheets leave the panel at once. */
export function supersedeAsks(callIds: readonly string[]): void {
  let changed = false;
  for (const id of callIds)
    if (!supersededIds.has(id)) {
      supersededIds.add(id);
      changed = true;
    }
  if (changed) emit();
}
/** Test reset for the superseded set. */
export function resetSupersededAsks(): void {
  supersededIds.clear();
}
/** The call ids closed by a plain message. Ids are unique per call, so one set serves every thread. */
export function useSupersededAsks(): ReadonlySet<string> {
  const key = useSyncExternalStore(
    subscribeAskNote,
    () => [...supersededIds].join("|"),
    () => "",
  );
  return new Set(key === "" ? [] : key.split("|"));
}

const openedAsks = new Set<string>();
/** The owner opened this thread's questionnaire in the bar (badge or minimized-icon tap). A card arriving never does; it only moves the badge. */
export function setAskOpened(threadId: string, open: boolean): void {
  if (open === openedAsks.has(threadId)) return;
  if (open) openedAsks.add(threadId);
  else openedAsks.delete(threadId);
  emit();
}
export function useAskOpened(threadId: string): boolean {
  return useSyncExternalStore(
    subscribeAskNote,
    () => openedAsks.has(threadId),
    () => false,
  );
}

/**
 * The question the bar's composer is docked into: the sheet publishes it while an answer is open, the bar's composer reads it, moves into `slot`
 * and swaps its text, images, mic and send for the answer's. The bar's own thread draft is never touched while docked.
 */
export interface AskDock {
  qid: string;
  /** "Name?": what the owner is answering, shown above the field. */
  label: string;
  /** The field's empty box in the sheet; the composer renders into it. */
  slot: HTMLElement | null;
  text: string;
  files: Attachments | undefined;
  error: string | undefined;
  busy: boolean;
  onText(v: string): void;
  /** The send button / Enter: saves the answer on the wolf (Next for the question, not a thread message). */
  onCommit(): void;
  /** Esc: the dock goes back to the bar. */
  onClose(): void;
}
const docks = new Map<string, AskDock>();
const slotEls = new Map<string, HTMLElement>();

/** The open answer's dock for a card (null when none is open). */
export function setAskDock(threadId: string, callId: string, d: Omit<AskDock, "slot"> | null): void {
  const k = keyOf(threadId, callId);
  if (d) docks.set(k, { ...d, slot: slotEls.get(k) ?? null });
  else docks.delete(k);
  emit();
}
/** The sheet's field box registers where the composer lands (null on unmount). */
export function setAskDockSlot(threadId: string, callId: string, el: HTMLElement | null): void {
  const k = keyOf(threadId, callId);
  if (el) slotEls.set(k, el);
  else slotEls.delete(k);
  const d = docks.get(k);
  if (d && d.slot !== (el ?? null)) docks.set(k, { ...d, slot: el });
  emit();
}
export const getAskDock = (threadId: string, callId: string): AskDock | undefined => docks.get(keyOf(threadId, callId));
export function useAskDock(threadId: string, callId: string): AskDock | undefined {
  return useSyncExternalStore(
    subscribeAskNote,
    () => docks.get(keyOf(threadId, callId)),
    () => undefined,
  );
}
