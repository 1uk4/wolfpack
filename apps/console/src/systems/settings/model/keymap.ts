// Key bindings as text such as "Mod+Shift+k": read from an event, merged with overrides, shown as a keycap.

export type Keymap = Record<string, string>;

interface KeyEventLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock"]);

/** The binding a key event stands for, or null while only a modifier is held. */
export function eventBinding(e: KeyEventLike): string | null {
  if (MODIFIER_KEYS.has(e.key)) return null;
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push("Mod");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  parts.push(e.key.length === 1 ? e.key.toLowerCase() : e.key);
  return parts.join("+");
}

export function effectiveBindings(defaults: Keymap, overrides: Keymap): Keymap {
  return { ...defaults, ...overrides };
}

const MAC_SYMBOL: Record<string, string> = { Mod: "\u2318", Alt: "\u2325", Shift: "\u21e7" };
const WORD: Record<string, string> = { Mod: "Ctrl" };

export function formatBinding(binding: string, mac: boolean): string {
  const parts = binding.split("+").map((p) => {
    if (mac && MAC_SYMBOL[p]) return MAC_SYMBOL[p];
    if (!mac && WORD[p]) return WORD[p];
    return p.length === 1 ? p.toUpperCase() : p;
  });
  return mac ? parts.join("") : parts.join("+");
}
