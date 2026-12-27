// What a trigger hook (useMentionMenu) is given and what it gives back to useComposerTriggers.
import type { ReactNode } from "react";
import type { TriggerItem } from "./trigger";
import type { TriggerMenuOptions, TriggerMenuState } from "./use-trigger-menu";

export type TriggerField = Pick<TriggerMenuOptions<TriggerItem>, "text" | "caret" | "focused" | "onApply">;

export interface ComposerMenu {
  state: TriggerMenuState<TriggerItem>;
  /** The listbox's accessible name. */
  label: string;
  empty: ReactNode;
}
