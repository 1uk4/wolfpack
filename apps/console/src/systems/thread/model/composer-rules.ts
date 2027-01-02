// What a key press and a refused send do in the composer. Pure, so the table is pinned without a DOM.

/** Enter on the button's state: while a turn runs, text steers and an empty field stops. */
export function enterAction(state: { busy: boolean; canSend: boolean }): "stop" | "send" | "none" {
  if (state.canSend) return "send";
  return state.busy ? "stop" : "none";
}

export interface KeyState {
  key: string;
  shift: boolean;
  /** Cmd or Ctrl. */
  mod: boolean;
  busy: boolean;
  canSend: boolean;
  /** A coarse pointer (phone, tablet): Enter is a newline there. */
  touch: boolean;
  /** An IME composition is open: Enter confirms it. */
  composing: boolean;
}

/** "newline" means: leave the key to the textarea. */
export function keyAction(s: KeyState): "send" | "stop" | "none" | "newline" {
  if (s.key !== "Enter" || s.composing) return "newline";
  if (s.mod) return enterAction(s);
  if (s.shift || s.touch) return "newline";
  return enterAction(s);
}

/** TH-01.29: where a page-level drop (or an unhandled image paste) goes: the open inline answer composer, else the docked bar, else the questionnaire note, else the chat composer. */
export function dropTarget(s: { inlineAnswer: boolean; bar: boolean; note: boolean }): "inline" | "bar" | "note" | "composer" {
  if (s.inlineAnswer) return "inline";
  if (s.bar) return "bar";
  return s.note ? "note" : "composer";
}

/** The text a refused send gives back: the failed text first, then anything typed since. */
export function mergeRestore(failed: string, typedSince: string): string {
  return typedSince === "" ? failed : `${failed}\n${typedSince}`;
}

/** An edited queued message goes first, a blank line, then whatever the field already held. */
export function mergeEdit(queued: string, draft: string): string {
  return draft === "" ? queued : `${queued}\n\n${draft}`;
}

type HintCard = { card: { tool: string; paged?: boolean; meta?: Record<string, unknown> | undefined } };
export const staysOpen = (c: HintCard): boolean => c.card.meta?.["stays"] === true;

/** TH-01.37: the line above the composer while cards wait (null: none). Typing a message replaces open questions or cancels a tool confirmation. */
export function replaceHint(cards: readonly HintCard[]): string | null {
  if (cards.length === 0) return null;
  const closing = cards.filter((c) => !staysOpen(c));
  if (closing.length === 0) return "Your questions stay open when you send a message.";
  return closing.some((c) => c.card.paged === true || c.card.tool === "ask")
    ? "Sending a message closes the questions. To keep your answers, tap Submit and add a note."
    : "Sending a message cancels this confirmation.";
}
