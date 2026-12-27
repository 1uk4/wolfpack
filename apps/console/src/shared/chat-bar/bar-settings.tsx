"use client";

/**
 * The floating chat's settings gear (top-right icon group): a small toggle list for the attached thread. A compact popover above the bar
 * on desktop, a bottom sheet (rows of at least 44px) on the phone. Holds the thread's Autonomy level (Ask me / Auto-ship / Hands-off), bound to its own setting on the wolf and written through the composer deps.
 */
import { BAR_ICON } from "./bar-icon-button";
import { SettingsIcon } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { autonomyLevelsFor, autonomyNote, peekSharedThreadSettings, settingsValuesOf, sharedThreadSettings } from "../../systems/thread/model/thread-settings";
import { cn } from "../ui/cn";
import { Switch } from "../ui/form";
import { Hint } from "../ui/hint";
import { useFrameComposerDeps, useFrameThreads } from "../shell/frame-data";
import { BAR_Z } from "./bar-z";

export function BarSettings({
  threadId,
  phone,
  buttonClass,
  extra,
}: {
  threadId: string;
  phone: boolean;
  buttonClass: string;
  /** Extra rows above the toggles (the phone's Full screen); gets the menu's close. */ extra?: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement | null>(null);
  const gear = useRef<HTMLButtonElement | null>(null);
  // Every close (Esc, outside press, the sheet's backdrop) hands focus back to the gear.
  const close = useCallback(() => {
    setOpen(false);
    gear.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: Event) => {
      if (box.current && !box.current.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      close();
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, close]);

  // A subagent thread has no composer settings (the wolf refuses them): only the caller's extra rows are left, else no gear at all.
  const { load } = useFrameThreads();
  const subagent = load.status === "ready" && load.data.find((t) => t.id === threadId)?.kind === "subagent";
  if (subagent && !extra) return null;

  return (
    <div ref={box} className="relative flex items-center">
      <Hint label="Settings">
        <button
          ref={gear}
          type="button"
          data-testid="chat-bar-settings"
          aria-label="Settings"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => (open ? close() : setOpen(true))}
          className={buttonClass}
        >
          <SettingsIcon aria-hidden className={BAR_ICON} />
        </button>
      </Hint>
      {open && <SettingsMenu threadId={threadId} phone={phone} onClose={close} extra={extra} />}
    </div>
  );
}

const FOCUSABLE = "button:not(:disabled), [href], input:not(:disabled), [tabindex]:not([tabindex='-1'])";

/**
 * Whether a send while busy steers: the state the Steer switch shows (the shared per-thread controller, so a toggle counts for the next send),
 * else the list row. Unknown (no controller, no row value): false, so the message queues instead of steering.
 */
export function useThreadSteer(threadId: string): boolean {
  const { load } = useFrameThreads();
  const row = load.status === "ready" ? load.data.find((t) => t.id === threadId) : undefined;
  const rowSteer = row?.settings ? settingsValuesOf(row.settings).steer : undefined;
  const [, bump] = useState(0);
  const held = peekSharedThreadSettings(threadId);
  useEffect(() => {
    const c = peekSharedThreadSettings(threadId);
    return c?.subscribe(() => bump((n) => n + 1));
  }, [threadId, held]);
  if (held && (rowSteer === undefined || held.get().steer !== undefined)) return held.get().steer !== false;
  return rowSteer === undefined ? false : rowSteer !== false;
}

/** The thread's settings from the thread list row; a change shows at once and is written through the composer deps. */
function useBarThreadSettings(threadId: string) {
  const { load } = useFrameThreads();
  const deps = useFrameComposerDeps();
  const row = load.status === "ready" ? load.data.find((t) => t.id === threadId) : undefined;
  const server = row?.settings ? settingsValuesOf(row.settings) : undefined;
  const mergeTarget = row?.mergeTarget;
  const kind = row?.kind;
  const loaded = load.status === "ready";
  const loadFailed = load.status === "error";
  const settings = useMemo(
    () => sharedThreadSettings(threadId, server ?? { tier: "main", autonomy: "ask", steer: true }, (patch) => deps.updateSettings(threadId, patch)),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `server` only seeds; adopt() below follows it
    [threadId, deps],
  );
  useEffect(() => {
    if (server) settings.adopt(server);
  }, [settings, server?.tier, server?.autonomy, server?.steer]); // oxlint-disable-line react-hooks/exhaustive-deps
  const [state, setState] = useState(settings.get());
  useEffect(() => {
    setState(settings.get());
    return settings.subscribe(() => setState(settings.get()));
  }, [settings]);
  return { state, loaded, loadFailed, mergeTarget, kind, change: settings.change };
}

/** Mounted only while open, so the thread's settings are read when the owner looks, not for every bar. */
function SettingsMenu({
  threadId,
  phone,
  onClose,
  extra,
}: {
  threadId: string;
  phone: boolean;
  onClose: () => void;
  extra?: (close: () => void) => ReactNode;
}) {
  const { state, loaded, loadFailed, mergeTarget, kind, change } = useBarThreadSettings(threadId);
  const dialog = useRef<HTMLDivElement | null>(null);
  const autonomyId = useId();
  const noteId = useId();
  const levels = autonomyLevelsFor(kind);
  // A home thread never shows Hands-off; a stored hands-off still reads as Auto-ship there (the nearest shown level).
  const current = levels.some((l) => l.id === state.autonomy) ? state.autonomy : "auto-ship";
  // Roving tabindex: one tab stop; arrows, Home and End move the selection.
  const onRadioKey = (e: React.KeyboardEvent) => {
    const i = levels.findIndex((l) => l.id === current);
    const to =
      e.key === "ArrowRight" || e.key === "ArrowDown"
        ? (i + 1) % levels.length
        : e.key === "ArrowLeft" || e.key === "ArrowUp"
          ? (i - 1 + levels.length) % levels.length
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? levels.length - 1
              : -1;
    if (to < 0) return;
    e.preventDefault();
    void change({ autonomy: levels[to]!.id });
    e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')[to]?.focus();
  };
  const steerId = useId();
  const row = cn("flex w-full items-center gap-2 rounded-md px-2 py-1 text-sm", phone && "min-h-11");

  // Focus moves in on open (the dialog itself until the switch is enabled, then the checked autonomy radio, else the first control).
  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    const inside = document.activeElement && d.contains(document.activeElement) && document.activeElement !== d;
    if (inside) return;
    (d.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]:not(:disabled)') ?? d.querySelector<HTMLElement>(FOCUSABLE) ?? d).focus();
  }, [loaded, loadFailed]);

  // On the phone sheet, Tab stays inside it.
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!phone || e.key !== "Tab" || !dialog.current) return;
    const items = Array.from(dialog.current.querySelectorAll<HTMLElement>(FOCUSABLE));
    if (items.length === 0) {
      e.preventDefault();
      return;
    }
    const first = items[0]!;
    const last = items[items.length - 1]!;
    const at = document.activeElement;
    if (e.shiftKey && (at === first || at === dialog.current)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && at === last) {
      e.preventDefault();
      first.focus();
    }
  };

  return (
    <>
      {phone && (
        <button
          type="button"
          tabIndex={-1}
          aria-label="Close settings"
          data-testid="bar-settings-backdrop"
          onClick={onClose}
          className={`fixed inset-0 ${BAR_Z.chatSheet} bg-black/40 motion-safe:animate-in motion-safe:fade-in motion-safe:duration-200`}
        />
      )}
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- container handles bubbled keys/clicks for its focusable children */}
      <div
        ref={dialog}
        role="dialog"
        tabIndex={-1}
        aria-label="Chat settings"
        data-testid="chat-bar-settings-menu"
        data-layout={phone ? "sheet" : "popover"}
        onKeyDown={onKeyDown}
        className={cn(
          `${BAR_Z.menu} border bg-popover/95 p-1 outline-none backdrop-blur-xl motion-safe:animate-in motion-safe:fade-in motion-safe:duration-150`,
          phone
            ? "fixed inset-x-0 bottom-0 rounded-t-2xl border-b-0 pb-safe motion-safe:slide-in-from-bottom-4"
            : "absolute bottom-full right-0 mb-2 w-64 rounded-xl motion-safe:zoom-in-95",
        )}
      >
        {extra?.(onClose)}
        {kind === "subagent" ? null : loadFailed && !loaded ? (
          <p data-testid="bar-settings-load-failed" className={cn(row, "text-muted-foreground")}>
            Couldn't load settings
          </p>
        ) : (
          <div className="px-2 py-1">
            <span id={autonomyId} className="text-sm">
              Autonomy
            </span>
            <div
              role="radiogroup"
              tabIndex={-1}
              aria-labelledby={autonomyId}
              aria-describedby={noteId}
              data-testid="bar-autonomy"
              onKeyDown={onRadioKey}
              className={cn("mt-1 grid rounded-lg bg-muted/70 p-0.5 ring-1 ring-border/60", levels.length === 2 ? "grid-cols-2" : "grid-cols-3")}
            >
              {levels.map((l) => (
                <button
                  key={l.id}
                  type="button"
                  role="radio"
                  aria-checked={current === l.id}
                  tabIndex={l.id === current ? 0 : -1}
                  disabled={!loaded}
                  onClick={() => void change({ autonomy: l.id })}
                  className={cn(
                    "flex items-center justify-center rounded-md px-1 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
                    phone ? "min-h-11" : "min-h-7",
                    current === l.id ? "bg-background text-foreground shadow-sm ring-1 ring-border/60" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {l.label}
                </button>
              ))}
            </div>
            <p id={noteId} data-testid="bar-autonomy-note" className="mt-1 text-xs text-muted-foreground">
              {autonomyNote(state.autonomy, mergeTarget)}
            </p>
          </div>
        )}
        {loaded && kind !== "subagent" && (
          <label htmlFor={steerId} className={cn(row, "cursor-pointer flex-wrap hover:bg-muted/60")}>
            <span className="min-w-0 flex-1">Steer</span>
            <Switch id={steerId} checked={state.steer !== false} onCheckedChange={(next) => void change({ steer: next })} aria-label="Steer" />
            <span data-testid="bar-steer-hint" className="basis-full text-xs text-muted-foreground">
              {state.steer !== false ? "Messages sent while the wolf works go into the current turn" : "Messages wait and run after the current turn"}
            </span>
          </label>
        )}
        {state.error && (
          <p role="alert" data-testid="bar-settings-error" className="px-2 py-1 text-xs text-destructive">
            {state.error}
          </p>
        )}
      </div>
    </>
  );
}
