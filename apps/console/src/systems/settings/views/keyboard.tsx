"use client";
import { SettingsGroup } from "../../../shared/ui/settings-rows";
// Settings > Keyboard: the shortcuts grouped by where they work, with a per-action rebind kept on this device.
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { cn } from "../../../shared/ui/cn";
import { effectiveBindings, eventBinding, formatBinding, type Keymap } from "../model/keymap";
import { SettingsRow } from "./controls";

export type KeyScope = "Global" | "Chat" | "Graph" | "Chat bar";

export interface KeyAction {
  id: string;
  label: string;
  binding: string;
  scope: KeyScope;
  displayOnly?: boolean;
}

export const KEYMAP_STORAGE_KEY = "wolfpack:keymap";

export const KEY_ACTIONS: readonly KeyAction[] = [
  { id: "close", label: "Close the open dialog or sheet", binding: "Escape", scope: "Global", displayOnly: true },
];

const SCOPES: readonly KeyScope[] = ["Global", "Chat", "Graph", "Chat bar"];

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;

function deviceStore(): Store {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function readOverrides(store: Store): Keymap {
  try {
    const parsed: unknown = JSON.parse(store?.getItem(KEYMAP_STORAGE_KEY) ?? "null");
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter((e): e is [string, string] => typeof e[1] === "string"));
  } catch {
    return {};
  }
}

function writeOverrides(store: Store, o: Keymap): void {
  try {
    if (Object.keys(o).length === 0) store?.removeItem(KEYMAP_STORAGE_KEY);
    else store?.setItem(KEYMAP_STORAGE_KEY, JSON.stringify(o));
  } catch {
    /* storage full or blocked: the change lasts for this visit only */
  }
}

function detectMac(): boolean {
  return typeof navigator !== "undefined" && /mac/i.test(navigator.platform ?? "");
}

function detectTouchOnly(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(pointer: coarse)").matches && !window.matchMedia("(pointer: fine)").matches;
}

const BTN =
  "inline-flex min-h-11 min-w-11 items-center justify-center rounded-md border border-border px-3 text-sm text-foreground hover:bg-accent disabled:opacity-50";

interface Props {
  actions?: readonly KeyAction[];
  storage?: Store;
  mac?: boolean;
  touchOnly?: boolean;
}

export function KeyboardSection({ actions = KEY_ACTIONS, storage, mac, touchOnly }: Props): ReactNode {
  const store = storage === undefined ? deviceStore() : storage;
  const isMac = mac ?? detectMac();
  const [overrides, setOverrides] = useState<Keymap>(() => readOverrides(store));
  const [listening, setListening] = useState<string | null>(null);

  const update = useCallback(
    (next: Keymap) => {
      setOverrides(next);
      writeOverrides(store, next);
    },
    [store],
  );

  useEffect(() => {
    if (listening === null) return;
    const id = listening;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key === "Escape") {
        setListening(null);
        return;
      }
      const binding = eventBinding(e);
      if (binding === null) return;
      update({ ...overrides, [id]: binding });
      setListening(null);
    };
    const opts = { capture: true };
    window.addEventListener("keydown", onKey, opts);
    return () => {
      window.removeEventListener("keydown", onKey, opts);
    };
  }, [listening, overrides, update]);

  if (touchOnly ?? detectTouchOnly()) return <p className="text-sm text-muted-foreground">Keyboard shortcuts are for devices with a keyboard.</p>;

  const bound = effectiveBindings(Object.fromEntries(actions.map((a) => [a.id, a.binding])), overrides);

  return (
    <div className="pb-6">
      {SCOPES.map((scope) => {
        const inScope = actions.filter((a) => a.scope === scope);
        if (inScope.length === 0) return null;
        return (
          <div key={scope} role="group" aria-label={scope}>
            <SettingsGroup title={scope}>
              {inScope.map((a) => {
                const hearing = listening === a.id;
                return (
                  <SettingsRow key={a.id} label={a.label}>
                    {a.displayOnly ? (
                      <span className="text-xs text-muted-foreground">Fixed — part of this screen</span>
                    ) : (
                      <>
                        <kbd className={cn("rounded border border-border px-2 py-0.5 text-xs", hearing ? "text-muted-foreground" : "text-foreground")}>
                          {hearing ? "Press keys…" : formatBinding(bound[a.id] ?? a.binding, isMac)}
                        </kbd>
                        <button
                          type="button"
                          className={BTN}
                          aria-label={hearing ? `Cancel rebinding ${a.label}` : `Rebind ${a.label}`}
                          onClick={() => setListening(hearing ? null : a.id)}
                        >
                          {hearing ? "Cancel" : "Rebind"}
                        </button>
                        {overrides[a.id] !== undefined ? (
                          <button
                            type="button"
                            className={BTN}
                            aria-label={`Reset ${a.label}`}
                            onClick={() => {
                              const { [a.id]: _gone, ...rest } = overrides;
                              update(rest);
                            }}
                          >
                            Reset
                          </button>
                        ) : null}
                      </>
                    )}
                  </SettingsRow>
                );
              })}
            </SettingsGroup>
          </div>
        );
      })}
      <div className="flex flex-wrap items-center gap-3 px-1 py-1">
        <button type="button" className={BTN} disabled={Object.keys(overrides).length === 0} onClick={() => update({})}>
          Reset all to defaults
        </button>
        <span className="text-xs text-muted-foreground">Saved on this device.</span>
      </div>
    </div>
  );
}
