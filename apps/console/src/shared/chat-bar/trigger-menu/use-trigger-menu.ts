import { useId, useState, type KeyboardEvent } from "react";
import { filterItems, findTrigger, optionId, type ActiveTrigger, type TriggerItem, type TriggerRule } from "./trigger";
import type { TriggerMenuProps } from "./trigger-menu";

export interface TriggerMenuOptions<T extends TriggerItem> {
  rule: TriggerRule;
  items: readonly T[];
  /** The field's text and caret (the selection end). */
  text: string;
  caret: number;
  /** A pick: the new text, and where the caret goes in it. The caller writes both to the field. */
  onApply: (next: { text: string; caret: number }) => void;
}

export interface TriggerMenuState<T extends TriggerItem> {
  /** Call first in the field's onKeyDown; true means the menu took the key. */
  onKeyDown: (e: KeyboardEvent) => boolean;
  /** Spread on the field. Empty while closed, so two menus can share one field. */
  fieldProps: { "aria-autocomplete"?: "list"; "aria-controls"?: string; "aria-activedescendant"?: string };
  /** Spread on TriggerMenu, next to anchor, label and empty. */
  menuProps: Pick<TriggerMenuProps<T>, "id" | "open" | "items" | "query" | "activeId" | "onPick" | "onClose">;
}

function applyPick(text: string, trigger: ActiveTrigger, name: string): { text: string; caret: number } {
  const word = `${trigger.char}${name}`;
  const after = text.slice(trigger.end);
  return { text: text.slice(0, trigger.start) + word + (/^\s/.test(after) ? after : ` ${after}`), caret: trigger.start + word.length + 1 };
}

export function useTriggerMenu<T extends TriggerItem>({ rule, items, text, caret, onApply }: TriggerMenuOptions<T>): TriggerMenuState<T> {
  const id = useId();
  const trigger = findTrigger(text, caret, rule);
  // Escape closes this trigger word; it is forgotten once the caret leaves it or it is deleted.
  const [dismissed, setDismissed] = useState<number | null>(null);
  if (dismissed !== null && dismissed !== trigger?.start) setDismissed(null);
  const open = trigger !== null && dismissed !== trigger.start;
  const query = trigger?.query ?? "";
  const matches = open ? filterItems(items, query) : [];
  // The moved-to row belongs to one query: a new query starts at the top.
  const [moved, setMoved] = useState({ query: "", index: 0 });
  const index = moved.query === query ? Math.min(moved.index, Math.max(matches.length - 1, 0)) : 0;
  const active = matches[index];

  const onPick = (item: T) => {
    if (!trigger) return;
    setMoved({ query: "", index: 0 });
    // A picked name is still a trigger word if the caret returns to it: keep it closed.
    setDismissed(trigger.start);
    onApply(applyPick(text, trigger, item.label));
  };
  const onClose = () => setDismissed(trigger?.start ?? null);

  const onKeyDown = (e: KeyboardEvent): boolean => {
    if (!open || e.nativeEvent.isComposing || e.metaKey || e.ctrlKey || e.altKey) return false;
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (e.key === "Escape") onClose();
    else if (!active) return false;
    else if (step) setMoved({ query, index: (index + step + matches.length) % matches.length });
    else if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey) onPick(active);
    else return false;
    e.preventDefault();
    e.stopPropagation();
    return true;
  };

  return {
    onKeyDown,
    fieldProps: active ? { "aria-autocomplete": "list", "aria-controls": id, "aria-activedescendant": optionId(id, index) } : {},
    menuProps: { id, open, items, query, activeId: active?.id, onPick, onClose },
  };
}
