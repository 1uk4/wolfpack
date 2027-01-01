import { useId, useState, type KeyboardEvent } from "react";
import { filterItems, findTrigger, optionId, wordEnd, type ActiveTrigger, type TriggerItem, type TriggerRule } from "./trigger";
import type { TriggerMenuProps } from "./trigger-menu";

export interface TriggerMenuOptions<T extends TriggerItem> {
  rule: TriggerRule;
  items: readonly T[];
  /** The field's text and caret (the selection end). */
  text: string;
  caret: number;
  /** False closes the menu and keeps what Escape and picks closed. Default true. */
  focused?: boolean;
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
  const end = trigger.start + word.length;
  // Punctuation stays against the name; otherwise the caret goes past one space, added unless it is there.
  if (/^[^\s\p{L}\p{N}]/u.test(after)) return { text: text.slice(0, trigger.start) + word + after, caret: end };
  return { text: text.slice(0, trigger.start) + word + (after.startsWith(" ") ? after : ` ${after}`), caret: end + 1 };
}

export function useTriggerMenu<T extends TriggerItem>({ rule, items, text, caret, focused = true, onApply }: TriggerMenuOptions<T>): TriggerMenuState<T> {
  const id = useId();
  const trigger = findTrigger(text, caret, rule);
  // Escape closes this trigger word; it is forgotten once the caret leaves it or it is deleted.
  const [dismissed, setDismissed] = useState<number | null>(null);
  if (dismissed !== null && dismissed !== trigger?.start) setDismissed(null);
  // A picked word stays closed, wherever the caret goes, until it is edited.
  const [picked, setPicked] = useState<readonly { start: number; word: string }[]>([]);
  const intact = picked.filter((p) => text.slice(p.start, wordEnd(text, p.start + p.word.length)) === p.word);
  if (intact.length !== picked.length) setPicked(intact);
  const open = focused && trigger !== null && dismissed !== trigger.start && !intact.some((p) => p.start === trigger.start);
  const query = trigger?.query ?? "";
  const matches = open ? filterItems(items, query) : [];
  // The highlight is an item, held for one trigger and query, so items that arrive or reorder do not move it.
  const [held, setHeld] = useState<{ start: number; query: string; id: string } | null>(null);
  const kept = held && held.start === trigger?.start && held.query === query ? matches.find((i) => i.id === held.id) : undefined;
  const active = kept ?? matches[0];
  if (!open && held) setHeld(null);
  if (open && active && !kept) setHeld({ start: trigger.start, query, id: active.id });
  const index = active ? matches.indexOf(active) : -1;

  const onPick = (item: T) => {
    if (!trigger) return;
    const name = item.insert ?? item.label;
    setPicked([...intact, { start: trigger.start, word: `${trigger.char}${name}` }]);
    onApply(applyPick(text, trigger, name));
  };
  const onClose = () => setDismissed(trigger?.start ?? null);

  const onKeyDown = (e: KeyboardEvent): boolean => {
    // 229: Safari reports the key that ends a composition this way, with isComposing already false.
    if (!open || e.nativeEvent.isComposing || e.keyCode === 229 || e.metaKey || e.ctrlKey || e.altKey) return false;
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (e.key === "Escape") onClose();
    else if (!active) return false;
    else if (step) setHeld({ start: trigger.start, query, id: matches[(index + step + matches.length) % matches.length]!.id });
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
