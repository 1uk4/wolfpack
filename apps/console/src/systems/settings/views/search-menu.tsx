"use client";
// A searchable menu for the font and model pickers. The trigger shows the current value; the menu has a focused search box, fuzzy results (best
// first, then alphabetical), Up/Down without wrapping, Enter to pick, Escape to close only the menu, and a click outside closes it.
// On a phone it is a bottom sheet with 44px rows. TODO(F17b sheet): use F17b's Sheet for the phone layout once that branch merges.
import { Check, ChevronDown } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { fuzzyRank } from "../model/fuzzy";

export interface MenuItem { key: string; label: string; /** Extra text matched by search (provider, id). */ search?: string; tag?: string; detail?: string; checked?: boolean; free?: boolean; muted?: boolean }

export function SearchMenu({ triggerLabel, ariaLabel, items, onPick, onOpen, disabled, loading, footer, allowCustom, placeholder, leading }: {
	triggerLabel: ReactNode;
	ariaLabel: string;
	items: readonly MenuItem[];
	onPick: (key: string, custom?: string) => void;
	/** Runs inside the click that opens the menu (the local-font API needs that gesture). */
	onOpen?: () => void;
	disabled?: boolean;
	loading?: boolean;
	footer?: ReactNode;
	/** A query that matches nothing offers one "Use '<query>'" row. */
	allowCustom?: boolean;
	placeholder: string;
	/** Rows kept first whatever the query (the default row). */
	leading?: readonly MenuItem[];
}): ReactNode {
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const [at, setAt] = useState(-1);
	const box = useRef<HTMLDivElement | null>(null);
	const input = useRef<HTMLInputElement | null>(null);
	const listId = useId();
	const ranked = useMemo(() => fuzzyRank(query, items, (i) => `${i.label} ${i.search ?? ""}`), [query, items]);
	const lead = (leading ?? []).filter((l) => query.trim() === "" || fuzzyRank(query, [l], (i) => `${i.label} ${i.search ?? ""}`).length > 0);
	const rows: { item: MenuItem; custom?: string }[] = [...lead, ...ranked].map((item) => ({ item }));
	if (rows.length === 0 && allowCustom && query.trim() !== "") rows.push({ item: { key: "__custom", label: `Use '${query.trim()}'` }, custom: query.trim() });

	useEffect(() => { if (open) input.current?.focus(); }, [open]);
	useEffect(() => {
		if (!open) return;
		const away = (e: Event) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
		document.addEventListener("pointerdown", away);
		document.addEventListener("mousedown", away);
		return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("mousedown", away); };
	}, [open]);

	const close = () => { setOpen(false); setQuery(""); setAt(-1); };
	const pick = (r: { item: MenuItem; custom?: string } | undefined) => { if (!r) return; onPick(r.item.key, r.custom); close(); };
	const keys = (e: React.KeyboardEvent) => {
		if (e.key === "ArrowDown") { e.preventDefault(); setAt((n) => Math.min(rows.length - 1, n + 1)); }
		else if (e.key === "ArrowUp") { e.preventDefault(); setAt((n) => Math.max(0, n - 1)); }
		else if (e.key === "Enter") { e.preventDefault(); pick(rows[at >= 0 ? at : 0]); }
		else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
	};

	return (
		<div ref={box} className="relative">
			<button
				type="button"
				aria-label={ariaLabel}
				aria-haspopup="listbox"
				aria-expanded={open}
				disabled={disabled}
				title={open ? undefined : "Choose from the list"}
				onClick={() => { if (open) close(); else { onOpen?.(); setOpen(true); } }}
				className="inline-flex min-h-11 max-w-[14rem] items-center gap-1 rounded-md border border-neutral-500/30 px-3 text-sm disabled:opacity-50"
			>
				<span className="truncate">{triggerLabel}</span>
				<ChevronDown className="size-4 shrink-0" aria-hidden="true" />
			</button>
			{open ? (
				<div className="fixed inset-x-0 bottom-0 z-50 max-h-[70vh] overflow-hidden rounded-t-lg border border-neutral-500/30 bg-white shadow-lg dark:bg-neutral-900 md:absolute md:inset-x-auto md:bottom-auto md:right-0 md:mt-1 md:w-72 md:rounded-md">
					<input
						ref={input}
						role="searchbox"
						aria-label={placeholder}
						aria-controls={listId}
						placeholder={placeholder}
						value={query}
						onChange={(e) => { setQuery(e.currentTarget.value); setAt(-1); }}
						onKeyDown={keys}
						className="min-h-11 w-full border-b border-neutral-500/20 bg-transparent px-3 text-sm outline-none"
					/>
					<ul id={listId} role="listbox" aria-label={ariaLabel} className="max-h-72 overflow-y-auto">
						{loading ? <li className="px-3 py-3 text-sm text-neutral-500">Loading…</li> : null}
						{rows.map((r, i) => (
							<li key={r.item.key} role="option" aria-selected={r.item.checked === true} data-active={i === at ? "" : undefined}>
								<button type="button" onClick={() => pick(r)} className={`flex min-h-11 w-full items-center gap-2 px-3 text-left text-sm hover:bg-neutral-500/10 ${i === at ? "bg-neutral-500/15" : ""}`}>
									{r.item.checked ? <Check className="size-4 shrink-0" aria-hidden="true" /> : <span className="size-4 shrink-0" />}
									<span className={`min-w-0 flex-1 truncate ${r.item.muted ? "text-neutral-500" : ""}`}>{r.item.label}</span>
									{r.item.tag ? <span className="shrink-0 rounded-full bg-neutral-500/15 px-2 text-xs text-neutral-600 dark:text-neutral-400">{r.item.tag}</span> : null}
									{r.item.detail ? <span className="shrink-0 text-xs text-neutral-500">{r.item.detail}</span> : null}
								</button>
							</li>
						))}
					</ul>
					{footer ? <p className="border-t border-neutral-500/20 px-3 py-2 text-xs text-neutral-500">{footer}</p> : null}
				</div>
			) : null}
		</div>
	);
}
