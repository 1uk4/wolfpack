// Keymap rules (pure). Overrides are device-local: actionId to binding such as "Mod+Shift+k" (Mod is Cmd on a Mac, Ctrl elsewhere).
export type Keymap = Record<string, string>;
export interface KeyEventLike { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }

const MODIFIERS = new Set(["Control", "Meta", "Alt", "Shift"]);

/** The binding for a key press, or null for a modifier-only press (those are ignored while listening). */
export function eventBinding(e: KeyEventLike): string | null {
	if (MODIFIERS.has(e.key)) return null;
	const parts = [e.ctrlKey || e.metaKey ? "Mod" : "", e.altKey ? "Alt" : "", e.shiftKey ? "Shift" : "", e.key.length === 1 ? e.key.toLowerCase() : e.key];
	return parts.filter(Boolean).join("+");
}

/** Overrides laid over the defaults. */
export function effectiveBindings(defaults: Keymap, overrides: Keymap): Keymap {
	return { ...defaults, ...overrides };
}

const MAC: Record<string, string> = { Mod: "⌘", Alt: "⌥", Shift: "⇧" };

/** A platform-formatted keycap text. */
export function formatBinding(binding: string, mac: boolean): string {
	const parts = binding.split("+");
	const last = parts.pop()!;
	const key = last.length === 1 ? last.toUpperCase() : last;
	if (mac) return [...parts.map((p) => MAC[p] ?? p), key].join("");
	return [...parts.map((p) => (p === "Mod" ? "Ctrl" : p)), key].join("+");
}
