"use client";
import { Check, ChevronDown, Layers } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { scopeLabel, type PanelScope } from "../panel-scope";

/** The panel's scope chip: shows the scope; tapping opens a list below it (in normal flow, so no clipping ancestor can cut it) to widen (All wolves), pick a wolf, or keep the current narrower scope.
 * Plain buttons: Escape or an outside tap closes it, focus moves into the list and returns to the chip, arrows move between items. */
export function ScopeChip({ scope, wolves, featureTitle, onChange }: { scope: PanelScope; wolves: readonly string[]; featureTitle?: string; onChange: (s: PanelScope) => void }): ReactNode {
	const [open, setOpen] = useState(false);
	const root = useRef<HTMLDivElement>(null);
	const chip = useRef<HTMLButtonElement>(null);
	const close = (): void => { setOpen(false); chip.current?.focus(); };
	const pick = (s: PanelScope): void => { close(); onChange(s); };
	const items: { key: string; label: string; scope: PanelScope }[] = [
		{ key: "all", label: "All wolves", scope: {} },
		...wolves.map((w) => ({ key: `w:${w}`, label: w, scope: { wolf: w } })),
		...(scope.feature ? [{ key: "cur", label: scopeLabel(scope, featureTitle), scope }] : []),
	];
	const current = scope.feature ? "cur" : scope.wolf ? `w:${scope.wolf}` : "all";
	useEffect(() => {
		if (!open) return;
		root.current?.querySelector<HTMLButtonElement>("[data-scope-item]")?.focus();
		const away = (e: PointerEvent): void => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
		document.addEventListener("pointerdown", away);
		return () => document.removeEventListener("pointerdown", away);
	}, [open]);
	const keys = (e: KeyboardEvent): void => {
		if (e.key === "Escape") { e.stopPropagation(); close(); return; }
		if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
		const all = [...(root.current?.querySelectorAll<HTMLButtonElement>("[data-scope-item]") ?? [])];
		const at = all.indexOf(document.activeElement as HTMLButtonElement);
		e.preventDefault();
		all[(at + (e.key === "ArrowDown" ? 1 : -1) + all.length) % all.length]?.focus();
	};
	return (
		<div ref={root} className="flex min-w-0 flex-col gap-1">
			<button ref={chip} type="button" onKeyDown={keys} aria-expanded={open} aria-label={`Scope: ${scopeLabel(scope, featureTitle)}`} className="inline-flex min-h-11 max-w-full items-center gap-2 self-start rounded-md bg-foreground/10 px-3 text-sm" onClick={() => (open ? close() : setOpen(true))}>
				<Layers className="size-4 shrink-0" aria-hidden />
				<span className="truncate">{scopeLabel(scope, featureTitle)}</span>
				<ChevronDown className="size-4 shrink-0" aria-hidden />
			</button>
			{open ? (
				<div className="flex w-full flex-col rounded-md border border-neutral-500/30 p-1">
					{items.map((i) => (
						<button key={i.key} type="button" onKeyDown={keys} data-scope-item aria-pressed={i.key === current} className="flex min-h-11 items-center gap-2 rounded px-3 text-left text-sm hover:bg-foreground/10" onClick={() => pick(i.scope)}>
							<Check className={`size-4 shrink-0 ${i.key === current ? "" : "invisible"}`} aria-hidden />
							<span className="truncate">{i.label}</span>
						</button>
					))}
				</div>
			) : null}
		</div>
	);
}
