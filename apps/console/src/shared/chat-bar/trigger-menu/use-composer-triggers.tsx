/**
 * The chat field's trigger menus. It keeps the caret, asks the open menu for each key, writes a pick and puts the caret after it.
 * A further trigger is one hook like useMentionMenu and one entry in `menus`; their rules must not be able to match the same text.
 */
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import type { TriggerItem } from "./trigger";
import { TriggerMenu } from "./trigger-menu";
import { useMentionMenu } from "./use-mention-menu";
import { useSkillMenu } from "./use-skill-menu";
import type { TriggerMenuOptions, TriggerMenuState } from "./use-trigger-menu";

export type TriggerField = Pick<TriggerMenuOptions<TriggerItem>, "text" | "caret" | "onApply">;

export interface ComposerMenu {
  state: TriggerMenuState<TriggerItem>;
  /** The listbox's accessible name. */
  label: string;
  empty: ReactNode;
}

export function useComposerTriggers({
  target,
  text,
  onText,
  fieldRef,
  off,
}: {
  target: { wolf: string; threadId: string };
  text: string;
  onText: (text: string) => void;
  fieldRef: RefObject<HTMLTextAreaElement | null>;
  /** No menus: the field is an answer's, or hidden. */
  off: boolean;
}) {
  const anchorRef = useRef<HTMLDivElement>(null);
  // Only typing or a pick sets the text the caret counts for: text written by anything else (a restored draft, dictation, a send) opens nothing.
  const [at, setAt] = useState({ text: "", caret: 0 });
  if (at.text !== "" && at.text !== text) setAt({ text: "", caret: 0 });
  const [focused, setFocused] = useState(false);
  const toPlace = useRef<number | null>(null);
  useLayoutEffect(() => {
    const caret = toPlace.current;
    if (caret === null) return;
    toPlace.current = null;
    fieldRef.current?.focus({ preventScroll: true });
    fieldRef.current?.setSelectionRange?.(caret, caret);
  });
  const field: TriggerField = {
    text,
    caret: !off && focused && at.text === text ? at.caret : 0,
    onApply: (next) => {
      toPlace.current = next.caret;
      setAt(next);
      onText(next.text);
    },
  };
  const menus = [useMentionMenu(target, field), useSkillMenu(target, field)];
  return {
    /** The box the menus open above; it holds the field. */
    anchorRef,
    /** On the field's change: what was typed, and where the caret now is. */
    onType: (el: HTMLTextAreaElement) => {
      setFocused(true);
      setAt({ text: el.value, caret: el.selectionEnd });
    },
    /** On the field's select: the caret moved, the text did not. */
    onCaret: (el: HTMLTextAreaElement) => setAt((was) => (was.text === el.value ? { text: was.text, caret: el.selectionEnd } : was)),
    onFocus: () => setFocused(true),
    onBlur: () => setFocused(false),
    /** First in the field's onKeyDown; true means an open menu took the key. */
    onKeyDown: (e: KeyboardEvent) => menus.some((m) => m.state.onKeyDown(e)),
    fieldProps: Object.assign({}, ...menus.map((m) => m.state.fieldProps)) as TriggerMenuState<TriggerItem>["fieldProps"],
    menus: menus.map((m) => <TriggerMenu key={m.label} {...m.state.menuProps} anchor={anchorRef} label={m.label} empty={m.empty} />),
  };
}
