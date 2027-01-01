export const ACTIVE_BEAT_MS = 20_000;
export const ACTIVE_INPUT_MS = 120_000;

export interface ActiveEnv {
  now(): number;
  focused(): boolean;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  on(type: "input" | "focus", fn: () => void): () => void;
}

export function startActiveBeat(env: ActiveEnv, send: () => Promise<unknown>): () => void {
  let lastInput = -Infinity;
  let timer: unknown = null;
  const active = () => env.focused() && env.now() - lastInput < ACTIVE_INPUT_MS;
  const stop = () => {
    if (timer !== null) env.clearTimer(timer);
    timer = null;
  };
  const beat = () => {
    timer = null;
    if (!active()) return;
    void send().catch(() => {});
    timer = env.setTimer(beat, ACTIVE_BEAT_MS);
  };
  const off = [
    env.on("input", () => {
      lastInput = env.now();
      if (timer === null) beat();
    }),
    env.on("focus", () => {
      if (!env.focused()) stop();
      else if (timer === null) beat();
    }),
  ];
  return () => {
    stop();
    for (const f of off) f();
  };
}

const INPUT_EVENTS = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"] as const;

export function browserActiveEnv(): ActiveEnv {
  return {
    now: () => Date.now(),
    focused: () => document.visibilityState === "visible" && document.hasFocus(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    on: (type, fn) => {
      const listened: [EventTarget, string][] =
        type === "input"
          ? INPUT_EVENTS.map((e) => [window, e])
          : [
              [window, "focus"],
              [window, "blur"],
              [document, "visibilitychange"],
            ];
      for (const [t, e] of listened) t.addEventListener(e, fn, { capture: type === "input", passive: true });
      return () => {
        for (const [t, e] of listened) t.removeEventListener(e, fn, { capture: type === "input" });
      };
    },
  };
}
