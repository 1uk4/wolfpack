"use client";
// A button that opens a searchable list: a popover under the button that flips and shifts inside the viewport.
import { Check, ChevronDown } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { cn } from "../../../shared/ui/cn";
import { Popover, PopoverAnchor, PopoverContent } from "../../../shared/ui/popover";
import { fuzzyRank } from "../model/fuzzy";

export interface MenuItem {
  key: string;
  label: string;
  /** Extra words the search also looks at. */
  search?: string;
  tag?: string;
  detail?: string;
  checked?: boolean;
  /** Picking this entry has no fixed key of its own. */
  free?: boolean;
  muted?: boolean;
}

export interface SearchMenuProps {
  triggerLabel: ReactNode;
  ariaLabel: string;
  items: readonly MenuItem[];
  placeholder: string;
  onPick: (key: string, custom?: string) => void;
  onOpen?: () => void;
  disabled?: boolean;
  loading?: boolean;
  footer?: ReactNode;
  allowCustom?: boolean;
  /** Entries kept above the ranked ones. */
  leading?: readonly MenuItem[];
}

interface Row extends MenuItem {
  custom?: string;
}

function visibleRows(query: string, items: readonly MenuItem[], leading: readonly MenuItem[], allowCustom: boolean): Row[] {
  const q = query.trim();
  const head = q === "" ? [...leading] : fuzzyRank(q, leading, (i) => `${i.label} ${i.search ?? ""}`);
  const rows: Row[] = [...head, ...fuzzyRank(q, items, (i) => `${i.label} ${i.search ?? ""}`)];
  if (rows.length === 0 && allowCustom && q !== "") return [{ key: `custom:${q}`, label: `Use '${q}'`, custom: q }];
  return rows;
}

export function SearchMenu({
  triggerLabel,
  ariaLabel,
  items,
  placeholder,
  onPick,
  onOpen,
  disabled,
  loading,
  footer,
  allowCustom = false,
  leading = [],
}: SearchMenuProps): ReactNode {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<boolean>(false);
  const [active, setActive] = useState(-1);
  const rows = useMemo(() => visibleRows(query, items, leading, allowCustom), [query, items, leading, allowCustom]);

  const close = () => {
    setOpen(false);
    setQuery("");
    setActive(-1);
  };
  const pick = (row: Row) => {
    onPick(row.custom !== undefined ? row.custom : row.key, row.custom);
    close();
  };

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      e.nativeEvent.stopImmediatePropagation();
      close();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => Math.min(rows.length - 1, a + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => (a < 0 ? 0 : Math.max(0, a - 1)));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const row = rows[active < 0 ? 0 : active];
      if (row) pick(row);
    }
  };

  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        if (!o) close();
      }}
    >
      <PopoverAnchor asChild>
        <button
          type="button"
          aria-label={ariaLabel}
          aria-haspopup="listbox"
          aria-expanded={open}
          title={open ? undefined : "Choose from the list"}
          disabled={disabled}
          onClick={() => {
            onOpen?.();
            setOpen(true);
          }}
          className="inline-flex h-11 max-w-56 items-center gap-1 rounded-md border border-input bg-transparent px-2 text-sm text-foreground disabled:opacity-50"
        >
          <span className="min-w-0 truncate">{triggerLabel}</span>
          <ChevronDown className="size-4 shrink-0" aria-hidden="true" />
        </button>
      </PopoverAnchor>
      {open ? (
        <PopoverContent align="end" onOpenAutoFocus={(e) => e.preventDefault()} className="flex w-72 flex-col overflow-hidden p-0">
          <input
            ref={(el) => el?.focus()}
            type="text"
            aria-label={placeholder}
            placeholder={placeholder}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(-1);
            }}
            onKeyDown={onKey}
            className="h-11 w-full border-b border-border bg-transparent px-3 text-sm text-foreground outline-none placeholder:text-muted-foreground"
          />
          {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-to-interactive-role -- combobox pattern: the search input drives this listbox */}
          <ul role="listbox" aria-label={ariaLabel} className="min-h-0 overflow-y-auto">
            {loading ? <li className="px-3 py-2 text-sm text-muted-foreground">Loading…</li> : null}
            {rows.map((row, i) => (
              <li key={row.key} role="presentation">
                <button
                  type="button"
                  role="option"
                  aria-selected={row.checked === true}
                  onClick={() => pick(row)}
                  className={cn("flex h-11 w-full items-center gap-2 px-3 text-left text-sm", i === active && "bg-accent")}
                >
                  <span className="flex size-4 shrink-0 items-center justify-center">
                    {row.checked ? <Check className="size-4" aria-hidden="true" /> : null}
                  </span>
                  <span className={cn("min-w-0 flex-1 truncate", row.muted && "text-muted-foreground")}>{row.label}</span>
                  {row.tag ? <span className="shrink-0 rounded-full border border-border px-1.5 text-xs text-muted-foreground">{row.tag}</span> : null}
                  {row.detail ? <span className="shrink-0 text-xs text-muted-foreground">{row.detail}</span> : null}
                </button>
              </li>
            ))}
          </ul>
          {footer ? <div className="border-t border-border px-3 py-2 text-xs text-muted-foreground">{footer}</div> : null}
        </PopoverContent>
      ) : null}
    </Popover>
  );
}
