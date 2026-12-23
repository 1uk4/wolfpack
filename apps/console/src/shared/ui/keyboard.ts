/**
 * The console's keyboard map: what each shortcut does, how a key event becomes
 * a binding string, and how bindings are shown. User overrides persist in
 * localStorage under `wolfpack:keymap`.
 */

export type KeyScope = "global" | "chat" | "graph" | "chatbar";

type Row = readonly [label: string, scope: KeyScope, binding: string, displayOnly?: true];

// Keyed by action id. Display-only rows are shown in the cheat sheet but never dispatched.
const TABLE = {
  "toggle-dictation": ["Toggle dictation", "global", "mod+d"],
  "open-settings": ["Open settings", "global", "mod+,"],
  "open-palette": ["Command palette", "global", "mod+k"],
  "open-model-picker": ["Model selector", "global", "mod+shift+m"],
  "cycle-thinking": ["Cycle thinking level", "global", "shift+tab"],
  "toggle-sidebar": ["Toggle sessions sidebar", "global", "mod+b"],
  "sessions-search": ["Search sessions", "global", "mod+shift+f"],
  "jump-graph": ["Graph view", "global", "mod+g"],
  "new-session": ["New session", "global", "mod+n"],
  "rename-session": ["Rename session", "chat", "f2"],
  "toggle-user-thinking": ["Toggle all thinking", "chat", "mod+t"],
  "focus-chat-bar": ["Focus the chat bar", "chatbar", "mod+j"],
  "chat-bar-switcher": ["Chat bar · switch thread", "chatbar", "mod+shift+j"],
  find: ["Find", "global", "mod+f"],
  "cheat-sheet": ["Shortcut cheat sheet", "global", "?"],
  // Bare Space belongs to the dictation hook; dispatching it here would swallow Space everywhere.
  "space-dictation": ["Dictate · hold to send, tap to toggle", "chatbar", "space", true],
  "question-focus": ["Question · focus thinking ↔ rows", "chat", "tab", true],
  "question-next-row": ["Question · next row", "chat", "arrowdown", true],
  "question-prev-row": ["Question · previous row", "chat", "arrowup", true],
  "question-pick-row": ["Question · pick row", "chat", "space", true],
  "question-submit": ["Question · submit", "chat", "enter", true],
} as const satisfies Record<string, Row>;

export type KeyAction = keyof typeof TABLE;

export interface KeyboardActionDef {
  id: KeyAction;
  label: string;
  scope: KeyScope;
  binding: string;
  displayOnly?: boolean;
}

export const KEYBOARD_ACTIONS: readonly KeyboardActionDef[] = (Object.keys(TABLE) as KeyAction[]).map((id) => {
  const [label, scope, binding, displayOnly] = TABLE[id] as Row;
  return displayOnly ? { id, label, scope, binding, displayOnly } : { id, label, scope, binding };
});

const STORAGE_KEY = "wolfpack:keymap";

type Overrides = Partial<Record<KeyAction, string>>;

function store(): Storage | null {
  return typeof window === "undefined" ? null : window.localStorage;
}

/** Stored overrides, re-read on every call. Empty when unavailable or malformed. */
export function loadOverrides(): Overrides {
  try {
    const text = store()?.getItem(STORAGE_KEY);
    const parsed: unknown = text ? JSON.parse(text) : null;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Overrides) : {};
  } catch {
    return {};
  }
}

export function saveOverrides(map: Overrides): void {
  try {
    if (Object.keys(map).length === 0) store()?.removeItem(STORAGE_KEY);
    else store()?.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // storage full or blocked: the shortcut change just doesn't persist
  }
}

/** The binding currently in force for an action ("" for an unknown id). */
export function bindingForAction(action: KeyAction): string {
  return loadOverrides()[action] || (TABLE as Record<string, Row>)[action]?.[2] || "";
}

/** The dispatchable action bound to `binding`, if any. Display-only rows never match. */
export function actionForBinding(bound: string): KeyAction | undefined {
  return KEYBOARD_ACTIONS.find((a) => !a.displayOnly && bindingForAction(a.id) === bound)?.id;
}

/** Normalise a key event: `mod` (meta or ctrl), `alt`, `shift`, then the lowercased key. A bare printable key carries shift in its character. */
export function eventBinding(e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">): string {
  // Browser autofill fires keydown as a plain Event with no key: bind it to nothing.
  if (typeof e.key !== "string" || e.key === "") return "";
  const key = e.key.toLowerCase();
  const mod = Boolean(e.metaKey || e.ctrlKey);
  if (e.key.length === 1 && !mod && !e.altKey) return key;
  const parts: string[] = [];
  if (mod) parts.push("mod");
  if (e.altKey) parts.push("alt");
  if (e.shiftKey) parts.push("shift");
  parts.push(key);
  return parts.join("+");
}

/** The DOM event name used both to dispatch an action and to listen for it. */
export function kbdEventForAction(a: KeyAction): string {
  return `wolfpack:kbd-${a}`;
}

export const IS_MAC = typeof navigator !== "undefined" && /mac/i.test(navigator.platform || navigator.userAgent || "");

const KEY_NAMES: Record<string, string> = {
  arrowup: "↑",
  arrowdown: "↓",
  arrowleft: "←",
  arrowright: "→",
  enter: "↵",
  tab: "⇥",
  escape: "Esc",
  space: "Space",
};

/** A binding as the user reads it: `⌘⇧F` on a Mac, `Ctrl+Shift+F` elsewhere. */
export function formatBinding(spec: string): string {
  const parts = spec.split("+");
  const key = parts.pop() ?? "";
  const glyphs = IS_MAC ? { mod: "⌘", alt: "⌥", shift: "⇧" } : { mod: "Ctrl+", alt: "Alt+", shift: "Shift+" };
  const lead = parts.map((p) => glyphs[p as keyof typeof glyphs] ?? "").join("");
  return lead + (KEY_NAMES[key] ?? key.toUpperCase());
}
