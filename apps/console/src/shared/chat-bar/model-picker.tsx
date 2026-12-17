"use client";

/**
 * The one model picker, used by the chat bar's badge and by every settings page that picks a model. Presentational: it lists the hub catalog's rows
 * (provider tabs when there is more than one provider, name, one-line description, in/out price per 1M tokens, a check on the current pick), an
 * optional "default" row and an optional footer. A popover on desktop, a bottom sheet (rows of 44px or more) on the phone. The provider list comes
 * from the catalog rows only, so a new provider needs no change here. Rules live in model-picker-rules.ts.
 */
import { BotIcon, CheckIcon, KeyRoundIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { ModelRow } from "@wolfpack/protocol";
import { cn } from "../ui/cn";
import { Popover, PopoverAnchor, PopoverContent } from "../ui/popover";
import { Sheet } from "../ui/sheet";
import { pickerProviders, type PickerModel } from "./model-picker-rules";

export interface ModelRef {
	provider: string;
	id: string;
}

export interface ModelPickerProps {
	/** Catalog rows (`useModelCatalog().data`). Rows that are not coding-chat are not listed. */
	models: readonly ModelRow[];
	/** The current pick; null when none (the default row, if any, is ticked). Compared on provider and id. */
	value: ModelRef | null;
	/** Called with the picked row, or null for the default row. Return false (or reject) to keep the picker open. */
	onChange: (model: ModelRef | null) => void | boolean | Promise<void | boolean>;
	/** The first row, e.g. "Wolf default" with its detail. Omit for pickers that always hold a model. */
	defaultRow?: { label: string; detail?: string | null };
	/** Text under the rows, e.g. "Sticks to this thread." */
	footer?: ReactNode;
	/** Extra content above the footer, e.g. a warning or an error. */
	notice?: ReactNode;
	/** The button that opens the picker. */
	trigger: (state: { open: boolean; toggle: () => void }) => ReactNode;
	phone: boolean;
	disabled?: boolean;
	/** Disables the rows while a save runs. */
	busy?: boolean;
	/** Called when the picker opens (reset a stale error here). */
	onOpen?: () => void;
}

export function Mark() {
	return <BotIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />;
}

export function ModelPicker({ models, value, onChange, defaultRow, footer, notice, trigger, phone, disabled, busy, onOpen }: ModelPickerProps): ReactNode {
	const [open, setOpen] = useState(false);
	const [tab, setTab] = useState<string | null>(null);
	const providers = pickerProviders(models);
	const active = providers.find((p) => p.provider === (tab ?? value?.provider)) ?? providers[0];
	const toggle = () => {
		if (disabled) return;
		if (!open) { setTab(null); onOpen?.(); }
		setOpen(!open);
	};
	const pick = async (m: PickerModel | null) => {
		const r = await onChange(m ? { provider: m.provider, id: m.id } : null);
		if (r !== false) setOpen(false);
	};
	const rowCls = cn("flex min-h-11 items-center gap-2.5 px-3.5 py-2 text-left font-ui text-sm hover:bg-accent", phone && "min-h-14");

	const body = (
		<div data-testid="model-picker" data-layout={phone ? "sheet" : "popover"} role={phone ? undefined : "dialog"} aria-label={phone ? undefined : "Choose a model"}>
			{providers.length > 1 && <div className="flex gap-1.5 px-2.5 pb-1.5 pt-2.5">
				{providers.map((p) => (
					<button
						key={p.provider}
						type="button"
						data-testid={`model-tab-${p.provider}`}
						data-dim={p.dim ? "true" : undefined}
						aria-pressed={p.provider === active?.provider}
						onClick={() => setTab(p.provider)}
						className={cn("flex min-h-9 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-full border px-2 font-ui text-xs", phone && "min-h-11", p.provider === active?.provider && "border-primary bg-accent", p.dim && "border-dashed opacity-50")}
					>
						<Mark />
						{p.label}
						{p.dim && <KeyRoundIcon aria-hidden className="size-3" />}
					</button>
				))}
			</div>}
			<div className="flex flex-col">
				{defaultRow && (
					<button type="button" data-testid="model-default" onClick={() => void pick(null)} className={cn(rowCls, !value && "bg-accent/50")}>
						<span className="min-w-0 flex-1"><b className="font-semibold">{defaultRow.label}</b> <span className="text-xs text-muted-foreground">· {defaultRow.detail ?? "follows the wolf's setting"}</span></span>
						<span className="w-4">{!value && <CheckIcon aria-hidden className="size-4 text-primary" />}</span>
					</button>
				)}
				{active?.models.map((m) => {
					const cur = value?.provider === m.provider && value.id === m.id;
					return (
						<button key={m.id} type="button" data-testid={`model-row-${m.id}`} disabled={m.disabled || busy} aria-current={cur ? "true" : undefined} onClick={() => void pick(m)} className={cn(rowCls, "disabled:opacity-50 disabled:hover:bg-transparent", cur && "bg-accent/50")}>
							<span className="min-w-0 flex-1">
								<b className="font-semibold">{m.label}</b>
								{m.hint && <span className="text-xs text-muted-foreground"> · {m.hint}</span>}
								{(m.why ?? m.price) && <span className="block text-xs text-muted-foreground">{m.why ?? `${m.price} per 1M tokens (in / out)`}</span>}
							</span>
							<span className="w-4">{cur && <CheckIcon aria-hidden className="size-4 text-primary" />}</span>
						</button>
					);
				})}
			</div>
			{notice}
			{footer && <p className="border-t px-3.5 pb-2 pt-2 font-ui text-xs text-muted-foreground">{footer}</p>}
		</div>
	);

	const button = trigger({ open, toggle });
	if (phone) {
		return (
			<>
				{button}
				<Sheet open={open} onClose={() => setOpen(false)} title="Choose a model" layout="bottom">{body}</Sheet>
			</>
		);
	}
	return (
		<Popover open={open} onOpenChange={(o) => (o ? toggle() : setOpen(false))}>
			<PopoverAnchor asChild>{button}</PopoverAnchor>
			<PopoverContent side="top" align="start" className="w-[min(21rem,calc(100vw-1rem))] p-0">{body}</PopoverContent>
		</Popover>
	);
}
