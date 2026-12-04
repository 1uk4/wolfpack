"use client";
// Settings > Keyboard: device-local shortcut overrides in localStorage `wolfpack:keymap` (overrides only, over the defaults). No hub call, so it
// works offline. Only the actions the new shell really has are listed; today that is the fixed Escape. Hidden on touch-only devices.
import { RotateCcw } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Button } from "../../../shared/ui/page";
import { effectiveBindings, eventBinding, formatBinding, type Keymap } from "../model/keymap";
import { SectionTitle } from "./controls";

export interface KeyAction { id: string; label: string; scope: "Global" | "Chat" | "Graph" | "Chat bar"; binding: string; /** Part of a screen: listed, never rebound. */ displayOnly?: boolean }
export const KEYMAP_STORAGE_KEY = "wolfpack:keymap";
export const KEY_ACTIONS: readonly KeyAction[] = [
	{ id: "close-layer", label: "Close the open dialog or sheet", scope: "Global", binding: "Escape", displayOnly: true },
];
const BTN = "inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-md border border-neutral-500/30 px-3 text-sm hover:bg-neutral-500/10";
const SCOPES = ["Global", "Chat", "Graph", "Chat bar"] as const;

type StorageLike = { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void };

function readOverrides(s: StorageLike | null): Keymap {
	try {
		const v = JSON.parse(s?.getItem(KEYMAP_STORAGE_KEY) ?? "{}") as unknown;
		return v !== null && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).filter(([, b]) => typeof b === "string")) as Keymap : {};
	} catch { return {}; }
}

const isMac = (): boolean => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform ?? "");
const isTouchOnly = (): boolean => typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches && !window.matchMedia("(any-pointer: fine)").matches;
const deviceStorage = (): StorageLike | null => { try { return window.localStorage; } catch { return null; } };

export function KeyboardSection({ actions = KEY_ACTIONS, storage, mac, touchOnly }: { actions?: readonly KeyAction[]; storage?: StorageLike | null; mac?: boolean; touchOnly?: boolean }): ReactNode {
	const store = storage === undefined ? deviceStorage() : storage;
	const [overrides, setOverrides] = useState<Keymap>(() => readOverrides(store));
	const [listening, setListening] = useState<string | null>(null);
	const save = (next: Keymap) => {
		setOverrides(next);
		if (Object.keys(next).length === 0) store?.removeItem(KEYMAP_STORAGE_KEY);
		else store?.setItem(KEYMAP_STORAGE_KEY, JSON.stringify(next));
	};
	useEffect(() => {
		if (!listening) return;
		// Capture phase: the press is ours alone, no other handler sees it.
		const onKey = (e: KeyboardEvent) => {
			e.preventDefault();
			e.stopPropagation();
			e.stopImmediatePropagation();
			if (e.key === "Escape") { setListening(null); return; }
			const b = eventBinding(e);
			if (b === null) return;
			save({ ...overrides, [listening]: b });
			setListening(null);
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	});
	if (touchOnly ?? isTouchOnly()) return <p className="p-4 text-sm text-neutral-500">Keyboard shortcuts are for devices with a keyboard.</p>;
	const effective = effectiveBindings(Object.fromEntries(actions.map((a) => [a.id, a.binding])), overrides);
	const useMac = mac ?? isMac();
	return (
		<div className="pb-6">
			<SectionTitle>Keyboard</SectionTitle>
			{SCOPES.map((scope) => {
				const rows = actions.filter((a) => a.scope === scope);
				if (rows.length === 0) return null;
				return (
					<div key={scope} role="group" aria-label={scope} className="px-4 pt-3">
						<div className="pb-1 text-xs uppercase tracking-wide text-neutral-500">{scope}</div>
						{rows.map((a) => (
							<div key={a.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-500/15 py-2">
								<span className="min-w-[10rem] flex-1 text-sm">{a.label}</span>
								{listening === a.id ? <span className="text-sm">Press keys…</span> : <kbd className="rounded border border-neutral-500/30 px-2 py-0.5 text-xs">{formatBinding(effective[a.id]!, useMac)}</kbd>}
								{a.displayOnly ? <span className="text-xs text-neutral-500">Fixed — part of this screen</span> : (
									<>
										<button type="button" aria-label={listening === a.id ? `Cancel rebinding ${a.label}` : `Rebind ${a.label}`} onClick={() => setListening(listening === a.id ? null : a.id)} className={BTN}>{listening === a.id ? "Cancel" : "Rebind"}</button>
										{a.id in overrides ? <button type="button" aria-label={`Reset ${a.label}`} onClick={() => { const { [a.id]: _gone, ...rest } = overrides; save(rest); }} className={BTN}><RotateCcw className="size-4" aria-hidden="true" />Reset</button> : null}
									</>
								)}
							</div>
						))}
					</div>
				);
			})}
			<div className="flex flex-wrap items-center gap-3 px-4 pt-3">
				<Button disabled={Object.keys(overrides).length === 0} onClick={() => save({})}>Reset all to defaults</Button>
				<span className="text-xs text-neutral-500">Stored on this device ({KEYMAP_STORAGE_KEY}) — overrides only.</span>
			</div>
		</div>
	);
}
