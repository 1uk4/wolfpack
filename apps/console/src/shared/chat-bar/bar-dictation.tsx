"use client";

/**
 * The bar's dictation, over the thread system's engine (`useDictation`). The bar owns ONE run that outlives its composer (the composer
 * unmounts when the bar shrinks, and a run keeps going while the owner browses), so ChatBar holds `useBarDictation` and hands the result down.
 * This file adds what the bar's look needs on top of the engine: `active`, an awaitable `finish`, the keyless line that sends the owner to
 * Pack → Keys, the meter strip, the compact meter, and a tiny store that says whether the bar is on screen (a page composer then hides its own meter).
 */
import { Loader2Icon, MicIcon, SquareIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { METER_CELLS, METER_TICK_MS, pushLevel, type DictationEnv, type DictationPhase } from "../../systems/thread/model/dictation";
import { useDictation, type DictationState } from "../../systems/thread/views/use-dictation";
import { useSpaceDictation } from "./space-dictation";
import { linkFromFocused } from "../panes/pane-context";
import { cn } from "../ui/cn";
import { Hint } from "../ui/hint";

export type { DictationPhase };

/** The keyless line: the surface says the short truth instead of the token route's raw message. A click on it opens Pack → Keys. */
export const DICTATION_KEYLESS = "Dictation needs a Deepgram key";

/** Opens Settings → Connections, where the speech-to-text key is added. */
export function openDeepgramKeyInPack(): void {
  linkFromFocused("/settings?page=connections");
}

export interface BarDictation extends DictationState {
  /** A run is live (connecting, recording or finishing). */
  active: boolean;
  /** Ends the run and resolves once what was heard has landed (immediately when idle). */
  finish: () => Promise<void>;
  clearError: () => void;
}

/** `append` receives the finished transcript, once per run. */
export function useBarDictation(env: DictationEnv | undefined, append: (text: string) => void): BarDictation {
  const state = useDictation(env, append);
  const waiting = useRef<Array<() => void>>([]);
  const [hidden, setHidden] = useState(false);
  const { phase } = state;
  useEffect(() => {
    if (phase !== "idle") return;
    const w = waiting.current;
    waiting.current = [];
    for (const f of w) f();
  }, [phase]);
  const finish = useCallback(() => {
    if (state.phase === "idle") return Promise.resolve();
    return new Promise<void>((resolve) => {
      waiting.current.push(resolve);
      state.finish();
    });
  }, [state]);
  // The engine's error stays until the next start; "clear" hides it from the surface until a run starts again.
  useEffect(() => {
    if (phase !== "idle") setHidden(false);
  }, [phase]);
  const clearError = useCallback(() => setHidden(true), []);
  const error = hidden ? null : state.error;
  // Space: hold to dictate and send on release, tap to toggle (the key rules live in space-dictation).
  const live = useRef({ phase, toggle: state.toggle, finish, cancel: state.cancel });
  live.current = { phase, toggle: state.toggle, finish, cancel: state.cancel };
  useSpaceDictation({
    enabled: env !== undefined,
    isTarget: () => true,
    running: () => live.current.phase !== "idle",
    toggle: () => live.current.toggle(),
    finish: () => live.current.finish(),
    cancel: () => live.current.cancel(),
  });
  return { ...state, error, active: phase !== "idle", finish, clearError };
}

/** The last 48 samples of the run's level, one per tick, oldest first; starts blank with each run. */
function useLevelHistory(level: number, live: boolean): number[] {
  const [history, setHistory] = useState<number[]>(() => Array<number>(METER_CELLS).fill(0));
  const newest = useRef(level);
  newest.current = level;
  useEffect(() => {
    if (!live) return;
    setHistory(Array<number>(METER_CELLS).fill(0));
    const timer = setInterval(() => setHistory((h) => pushLevel(h, newest.current)), METER_TICK_MS);
    return () => clearInterval(timer);
  }, [live]);
  return history;
}

/** How many 4px cells (2px bar, 2px gap) fit the element, from 8 up to the history length. */
function useFittingCells(live: boolean): [number, (el: HTMLDivElement | null) => void] {
  const [cells, setCells] = useState(METER_CELLS);
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!live || !el || typeof ResizeObserver === "undefined") return;
    const measure = () => setCells(Math.min(METER_CELLS, Math.max(8, Math.trunc(el.clientWidth / 4))));
    measure();
    const watcher = new ResizeObserver(measure);
    watcher.observe(el);
    return () => watcher.disconnect();
  }, [live, el]);
  return [cells, setEl];
}

/** The waveform strip: a rolling 48-cell history of the live level (newest on the right), as many cells as the width holds. Only this strip repaints. */
export function LiveMeter({
  dictation,
  className,
  barClass = "bg-foreground/40",
}: {
  dictation: Pick<BarDictation, "level" | "active">;
  className?: string;
  barClass?: string;
}) {
  const history = useLevelHistory(dictation.level, dictation.active);
  const [cells, measure] = useFittingCells(dictation.active);
  return (
    <div ref={measure} className={className ?? "flex h-4 min-w-0 flex-1 items-center gap-[2px]"} data-testid="dictation-meter" aria-hidden>
      {history.slice(-cells).map((v, i) => (
        <span key={i} className={cn("min-w-0 flex-1 rounded-full", barClass)} style={{ height: `${2 + Math.round(v * 14)}px` }} />
      ))}
    </div>
  );
}

/** A narrow fixed-width meter for a compact view (the shrunk icon, the phone pill): shows only while a run is live. */
export function CompactMeter({ dictation }: { dictation: BarDictation }) {
  if (!dictation.active) return null;
  return <LiveMeter dictation={dictation} className="flex h-4 w-20 shrink-0 items-center gap-[2px]" />;
}

/** What a press on the mic does: a missing key goes to Pack → Keys, a live run is ended, anything else starts one. */
function useMicPress(d: BarDictation): { press: () => void; keyless: boolean; working: boolean } {
  const keyless = d.error === DICTATION_KEYLESS || d.keyMissing;
  const press = () => {
    if (!d.active && keyless) {
      d.clearError();
      openDeepgramKeyInPack();
      return;
    }
    d.toggle();
  };
  return { press, keyless, working: d.phase === "stopping" };
}

/**
 * The strip in the composer's slot. Idle it is one quiet wide button reading "Dictate" (a failure's reason takes the label's place, a missing
 * key reads as the keyless line and opens Pack → Keys). Live it is a red Stop pill, a pulse dot and the meter.
 */
export function DictationBar({ dictation }: { dictation: BarDictation }) {
  const { press, keyless, working } = useMicPress(dictation);
  const { error, active } = dictation;
  const Icon = working ? Loader2Icon : MicIcon;
  if (active) {
    return (
      <div data-testid="dictation-bar" className="flex w-full min-w-0 items-center gap-2">
        <Hint label="Stop dictation (Esc)" side="top">
          <button
            type="button"
            data-testid="dictation-toggle"
            aria-label="Stop dictation"
            disabled={working}
            onClick={press}
            className="hit-area-row flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-destructive/10 px-2 text-xs font-medium text-destructive hover:bg-destructive/20"
          >
            <Icon className={cn("size-3.5", working && "animate-spin")} />
            Stop
          </button>
        </Hint>
        <span aria-hidden className="size-1.5 shrink-0 animate-pulse rounded-full bg-destructive" />
        <LiveMeter dictation={dictation} />
      </div>
    );
  }
  const text = error ?? (keyless ? DICTATION_KEYLESS : "Dictate");
  return (
    <Hint label={text} side="top">
      <button
        type="button"
        data-testid="dictation-toggle"
        aria-label={error ? `Dictation failed: ${error}` : "Start dictation"}
        onClick={press}
        className="flex h-7 w-full items-center justify-center gap-1.5 rounded-md border border-border/50 bg-card/50 text-xs text-muted-foreground/70 backdrop-blur hover:border-border hover:text-muted-foreground"
      >
        <MicIcon className="size-3.5" />
        <span className="max-w-full truncate">{text}</span>
      </button>
    </Hint>
  );
}

/** Elapsed time of the live run as m:ss (the mock-up's .tm); starts at 0:00 with each run. */
export function ElapsedTime({ active }: { active: boolean }) {
  const [secs, setSecs] = useState(0);
  useEffect(() => {
    if (!active) return;
    setSecs(0);
    const t = setInterval(() => setSecs((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [active]);
  return (
    <span data-testid="dictation-elapsed" className="shrink-0 font-mono text-xs text-muted-foreground">
      {Math.floor(secs / 60)}:{String(secs % 60).padStart(2, "0")}
    </span>
  );
}

/** The input pill's mic (the mock-up's .p-mic): 44px, filled, left of the text; while a run is live it is a Stop button in a destructive tint. Same press rules as the strip. */
export function DictationMicButton({ dictation }: { dictation: BarDictation }) {
  const { press, working } = useMicPress(dictation);
  const { active, error } = dictation;
  const name = active ? "Stop dictation" : error ? `Dictation failed: ${error}` : "Dictate";
  const tone = active ? "bg-destructive/15 text-destructive hover:bg-destructive/25" : "bg-accent text-foreground hover:bg-accent/70";
  return (
    <Hint label={active ? "Stop dictation (Esc)" : (error ?? "Dictate")} side="top">
      <button
        type="button"
        data-testid="dictation-toggle"
        data-active={active ? "true" : undefined}
        aria-label={name}
        disabled={working}
        onClick={press}
        className={cn("flex size-11 shrink-0 items-center justify-center rounded-md transition-colors duration-(--motion-fast)", tone)}
      >
        {working ? <Loader2Icon className="size-5 animate-spin" /> : active ? <SquareIcon className="size-5" /> : <MicIcon className="size-5" />}
      </button>
    </Hint>
  );
}

// --- the bar's on-screen flag and the composer's focus hook ---

const barListeners = new Set<() => void>();
let barShown = false;
/** ChatBar says whether it is on screen (it carries the meter, so a page composer hides its own). */
export function publishBarShown(shown: boolean): void {
  if (barShown === shown) return;
  barShown = shown;
  queueMicrotask(() => {
    for (const l of [...barListeners]) l();
  });
}
export function useBarShown(): boolean {
  return useSyncExternalStore(
    (l) => {
      barListeners.add(l);
      return () => void barListeners.delete(l);
    },
    () => barShown,
    () => false,
  );
}

let focusTarget: (() => void) | null = null;
/** The visible composer registers a focus function here; starting a run moves the caret into it. */
export function setDictationFocus(fn: (() => void) | null): void {
  focusTarget = fn;
}
/** Moves the caret into the registered composer (the start paths call it). */
export function focusDictationTarget(): void {
  focusTarget?.();
}
