"use client";
// React binding of the dictation engine: the phase, the sampled meter level, the keyless and error states.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createDictationEngine, METER_TICK_MS, type DictationEnv, type DictationPhase } from "../model/dictation";

export interface DictationState {
  phase: DictationPhase;
  /** 0..1, sampled every METER_TICK_MS while a run lives. */
  level: number;
  error: string | null;
  keyMissing: boolean;
  /** The finals heard so far in the live run (empty when idle). */
  transcript: string;
  start(): void;
  /** Ends the run and appends what was heard. */
  finish(): void;
  /** Ends the run and drops what was heard. */
  cancel(): void;
  toggle(): void;
}

/** `append` receives the finished transcript, once per run; it also runs after an unmount, so words are not lost. */
export function useDictation(env: DictationEnv | undefined, append: (text: string) => void): DictationState {
  const [phase, setPhase] = useState<DictationPhase>("idle");
  const [level, setLevel] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [keyMissing, setKeyMissing] = useState(false);
  const [transcript, setTranscript] = useState("");
  const latest = useRef(0);
  const appendRef = useRef(append);
  appendRef.current = append;
  const engine = useMemo(
    () =>
      env
        ? createDictationEngine(env, {
            append: (t) => appendRef.current(t),
            onPhase: setPhase,
            onLevel: (l) => {
              latest.current = l;
            },
            onError: setError,
            onKeyMissing: () => setKeyMissing(true),
            onTranscript: setTranscript,
          })
        : null,
    [env],
  );
  useEffect(() => () => engine?.stop(), [engine]);
  // The latest level is kept between ticks; it is reset only when a run ends.
  useEffect(() => {
    if (phase === "idle") {
      latest.current = 0;
      setLevel(0);
      setTranscript("");
      return;
    }
    const id = setInterval(() => setLevel(latest.current), METER_TICK_MS);
    return () => clearInterval(id);
  }, [phase]);
  const start = useCallback(() => {
    if (!engine || engine.phase() !== "idle") return;
    setError(null);
    setKeyMissing(false);
    void engine.start();
  }, [engine]);
  const finish = useCallback(() => engine?.stop(), [engine]);
  const cancel = useCallback(() => engine?.cancel(), [engine]);
  const toggle = useCallback(() => (engine?.phase() === "idle" ? start() : finish()), [engine, start, finish]);
  return { phase, level, error, keyMissing, transcript, start, finish, cancel, toggle };
}
