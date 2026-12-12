"use client";

/**
 * The chat bar's model badge (provider mark plus model name) and its picker: provider tabs on top, that provider's models with hint, the current one
 * ticked, and a footer. A popover above the bar on desktop, a bottom sheet (rows of 44px or more) on the phone. Rules live in model-picker-rules.ts.
 * Badge name: the model the last turns ran on (`effective` of GET /v1/threads/:id/model), else the stored pick, else the wolf's default.
 * A fallback (the stored pick could not run) turns the badge to the attention colour and the picker says so.
 */
import { BotIcon, CheckIcon, KeyRoundIcon } from "lucide-react";
import { useCallback, useState } from "react";
import { useSetThreadModel, useThreadModel, useWolfModelCatalog } from "../../systems/thread/hooks";
import { cn } from "../ui/cn";
import { Popover, PopoverAnchor, PopoverContent } from "../ui/popover";
import { Sheet } from "../ui/sheet";
import { bindingForAction, formatBinding } from "../ui/keyboard";
import { useFrameThreads } from "../shell/frame-data";
import { badgeOf, badgeVisible, compactLabel, defaultDetail, isCurrent, pickerProviders, providerLabel } from "./model-picker-rules";

export const MODEL_FOOTER = "Sticks to this thread. Workers keep their own models.";

function Mark() {
	return <BotIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />;
}

export function ModelBadge({ wolf, threadId, phone }: { wolf: string; threadId: string; phone: boolean }) {
	const [open, setOpen] = useState(false);
	const [tab, setTab] = useState<string | null>(null);
	const focusHint = formatBinding(bindingForAction("focus-chat-bar"));
	const thread = useThreadModel(threadId).data;
	const rows = useWolfModelCatalog(wolf).data;
	const set = useSetThreadModel(threadId);
	const { load } = useFrameThreads();
	const row = load.status === "ready" ? load.data.find((t) => t.id === threadId) : undefined;
	const badge = badgeOf(thread, rows, (row?.settings as { tier?: string } | undefined)?.tier);
	const dflt = defaultDetail(thread, rows);
	const providers = pickerProviders(rows ?? []);
	const { reset } = set;
	const toggle = useCallback(() => {
		setOpen((o) => {
			if (!o) { setTab(null); reset(); }
			return !o;
		});
	}, [reset]);
	const active = providers.find((p) => p.provider === (tab ?? badge.provider)) ?? providers[0];

	if (!badgeVisible(row as { kind?: string; closed?: boolean; parentThreadId?: string } | undefined)) return null;
	const pick = async (m: { provider: string; id: string } | null) => {
		const r = await set.run({ model: m ? { provider: m.provider, id: m.id } : null });
		if (r.ok) setOpen(false);
	};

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
				<button type="button" data-testid="model-default" onClick={() => void pick(null)} className={cn("flex min-h-11 items-center gap-2.5 px-3.5 py-2 text-left font-ui text-sm hover:bg-accent", phone && "min-h-14", !thread?.model && "bg-accent/50")}>
					<span className="min-w-0 flex-1"><b className="font-semibold">Wolf default</b> <span className="text-xs text-muted-foreground">· {dflt ?? "follows the wolf's setting"}</span></span>
					<span className="w-4">{!thread?.model && <CheckIcon aria-hidden className="size-4 text-primary" />}</span>
				</button>
				{active?.models.map((m) => {
					const cur = isCurrent(thread, m);
					return (
						<button key={m.id} type="button" data-testid={`model-row-${m.id}`} disabled={m.disabled || set.busy} aria-current={cur ? "true" : undefined} onClick={() => void pick(m)} className={cn("flex min-h-11 items-center gap-2.5 px-3.5 py-2 text-left font-ui text-sm hover:bg-accent disabled:opacity-50 disabled:hover:bg-transparent", phone && "min-h-14", cur && "bg-accent/50")}>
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
			{badge.warn && <p data-testid="model-fallback" className="px-3.5 pt-2 font-ui text-xs text-status-attention">The picked model can't run on this wolf, so the tier's model is running instead.</p>}
			{set.error && <p role="alert" data-testid="model-error" className="px-3.5 pt-2 font-ui text-xs text-destructive">{set.error.message}</p>}
			<p className="border-t px-3.5 pb-2 pt-2 font-ui text-xs text-muted-foreground">{MODEL_FOOTER}</p>
		</div>
	);

	const button = (
		<button
			type="button"
			data-testid="model-badge"
			data-warn={badge.warn ? "true" : undefined}
			aria-haspopup="dialog"
			aria-expanded={open}
			title={`Model: ${badge.label} (${focusHint} focuses the message box)`}
			onClick={toggle}
			className={cn("flex min-w-0 shrink-0 items-center gap-1.5 rounded-full border bg-accent/60 px-2 py-0.5 font-ui text-xs hover:bg-accent", phone && "min-h-11", badge.warn && "border-status-attention text-status-attention", open && !badge.warn && "border-primary")}
		>
			<Mark />
			<span className="max-w-28 truncate">{phone ? compactLabel(badge.label, badge.provider) : badge.label}</span>
		</button>
	);

	if (phone) {
		return (
			<>
				{button}
				<Sheet open={open} onClose={() => setOpen(false)} title="Choose a model" layout="bottom">{body}</Sheet>
			</>
		);
	}
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverAnchor asChild>{button}</PopoverAnchor>
			<PopoverContent side="top" align="start" className="w-[min(21rem,calc(100vw-1rem))] p-0">{body}</PopoverContent>
		</Popover>
	);
}
