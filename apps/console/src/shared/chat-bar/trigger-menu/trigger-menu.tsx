"use client";

/**
 * The list that opens above the chat field on a trigger character (`@`, `/`). The field keeps focus and drives it (useTriggerMenu); this is the
 * listbox alone, portalled and anchored on `anchor`, so no pane clips it.
 */
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { cn } from "../../ui/cn";
import { Popover, PopoverAnchor, PopoverContent } from "../../ui/popover";
import { filterItems, optionId, type TriggerItem } from "./trigger";

export interface TriggerMenuProps<T extends TriggerItem> {
  /** The listbox's DOM id. */
  id: string;
  open: boolean;
  /** Unfiltered: the menu lists those matching the query. */
  items: readonly T[];
  query: string;
  activeId: string | undefined;
  onPick: (item: T) => void;
  /** A press or focus outside the menu and its anchor, or Escape. */
  onClose: () => void;
  /** The element the menu opens above and takes its width from: the field or a box around it. It must contain the field, or focusing the field closes the menu. */
  anchor: RefObject<HTMLElement | null>;
  /** The listbox's accessible name. */
  label: string;
  /** Shown when nothing matches. */
  empty: ReactNode;
}

/** The empty state as shown; it hands its words to the live region, which was there before them. */
function Empty({ children, onText }: { children: ReactNode; onText: (text: string) => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => onText(box.current?.textContent ?? ""));
  useEffect(() => () => onText(""), [onText]);
  return (
    <div ref={box} className="flex min-h-11 items-center px-3.5 py-2 font-ui text-sm text-muted-foreground">
      {children}
    </div>
  );
}

export function TriggerMenu<T extends TriggerItem>(props: TriggerMenuProps<T>) {
  const [spoken, setSpoken] = useState("");
  return (
    <>
      <div role="status" className="sr-only">
        {spoken}
      </div>
      {props.open && <Menu {...props} onEmpty={setSpoken} />}
    </>
  );
}

function Menu<T extends TriggerItem>({
  id,
  items,
  query,
  activeId,
  onPick,
  onClose,
  anchor,
  label,
  empty,
  onEmpty,
}: TriggerMenuProps<T> & { onEmpty: (text: string) => void }) {
  const activeRow = useRef<HTMLDivElement>(null);
  useEffect(() => {
    activeRow.current?.scrollIntoView?.({ block: "nearest" });
  }, [activeId]);
  const matches = filterItems(items, query);
  return (
    <Popover open onOpenChange={(o) => !o && onClose()}>
      <PopoverAnchor virtualRef={anchor as RefObject<HTMLElement>} />
      <PopoverContent
        side="top"
        role="presentation"
        // Focus stays in the field.
        onOpenAutoFocus={(e) => e.preventDefault()}
        onCloseAutoFocus={(e) => e.preventDefault()}
        onEscapeKeyDown={(e) => e.isComposing && e.preventDefault()}
        onInteractOutside={(e) => {
          if (anchor.current?.contains(e.target as Node)) e.preventDefault();
        }}
        onMouseDown={(e) => e.preventDefault()}
        // Set here: the popover's own inline maxHeight beats a class.
        style={{ maxHeight: "min(18rem, var(--radix-popover-content-available-height))" }}
        className="w-[min(max(var(--radix-popover-trigger-width),18rem),calc(100vw-1rem))] py-1"
      >
        {matches.length === 0 ? (
          <Empty onText={onEmpty}>{empty}</Empty>
        ) : (
          <div id={id} role="listbox" aria-label={label}>
            {matches.map((item, i) => (
              // oxlint-disable-next-line jsx-a11y/click-events-have-key-events -- the field holds focus and takes the keys
              <div
                key={item.id}
                id={optionId(id, i)}
                ref={item.id === activeId ? activeRow : undefined}
                role="option"
                tabIndex={-1}
                aria-selected={item.id === activeId}
                onClick={() => onPick(item)}
                className={cn(
                  "flex min-h-11 cursor-pointer flex-col justify-center px-3.5 py-1.5 font-ui text-sm hover:bg-accent/50 md:min-h-9",
                  item.id === activeId && "bg-accent hover:bg-accent",
                )}
              >
                <span className="truncate font-semibold">{item.label}</span>
                {item.description && <span className="truncate text-xs text-muted-foreground">{item.description}</span>}
              </div>
            ))}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
