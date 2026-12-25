import { sanitizeMotionMode, type MotionMode } from "../live/motion-mode.ts";

const clamp = (v: number, min: number, max: number) => Math.min(Math.max(v, min), max);

/** Live overlay settings. Only `enabled` has UI so far; the rest are stored with defaults for the overlay task. */
export interface LiveSettings {
  /** The overlay on/off (the panel's Live toggle). */
  enabled: boolean;
  /** Seconds a subagent satellite stays after it goes quiet (0-300). */
  subagentFadeSec: number;
  /** Seconds a trail stays visible (0-300). */
  trailSec: number;
  /** Animation intensity, 1 (calm) to 5 (lively). */
  intensity: number;
  /** 'Motion': on (default) or off; off stops all live movement and ignores the OS Reduce motion switch. */
  motion: MotionMode;
  /** Show the memory/KB life layer (observe, consolidate, promote, curator) on the map. Default on. */
  memory: boolean;
  /** Show the home node and each wolf's link to it; off, the wolves float free among their threads. Default on. */
  home: boolean;
  /** Show the static den-topic nodes of the knowledge graph. Default off. */
  topics: boolean;
  /** Wolf force model: the Home spring and sub-agent pull weights, 0.1-5 (default 1). */
  homeSpring: number;
  subPull: number;
}
export const DEFAULT_LIVE_SETTINGS: LiveSettings = {
  enabled: true,
  subagentFadeSec: 15,
  trailSec: 15,
  intensity: 1,
  motion: "on",
  memory: true,
  home: true,
  topics: false,
  homeSpring: 1,
  subPull: 1,
};

/** Upper end of the fade and trail sliders, seconds. */
const LIVE_SEC_MAX = 300;
const LIVE_SEC_KNEE = 60;
const LIVE_POS_KNEE = 75;

/** Slider position 0-100 -> seconds. Two linear legs so 0-60 s gets 75% of the travel; whole seconds up to 60 s, steps of 5 s above. */
export function liveSecondsFromPosition(position: number): number {
  const p = clamp(Number.isFinite(position) ? position : 0, 0, 100);
  if (p <= LIVE_POS_KNEE) return Math.round((p / LIVE_POS_KNEE) * LIVE_SEC_KNEE);
  return Math.min(LIVE_SEC_MAX, LIVE_SEC_KNEE + Math.round((((p - LIVE_POS_KNEE) / (100 - LIVE_POS_KNEE)) * (LIVE_SEC_MAX - LIVE_SEC_KNEE)) / 5) * 5);
}

/** Seconds -> slider position 0-100 (inverse of liveSecondsFromPosition, clamped). */
export function liveSecondsToPosition(sec: number): number {
  const v = clamp(Number.isFinite(sec) ? sec : 0, 0, LIVE_SEC_MAX);
  if (v <= LIVE_SEC_KNEE) return (v / LIVE_SEC_KNEE) * LIVE_POS_KNEE;
  return LIVE_POS_KNEE + ((v - LIVE_SEC_KNEE) / (LIVE_SEC_MAX - LIVE_SEC_KNEE)) * (100 - LIVE_POS_KNEE);
}

/** "15s", "2m", "1.5m". */
export function formatLiveSeconds(sec: number): string {
  const v = Math.round(sec);
  return v < 60 ? `${v}s` : `${+(v / 60).toFixed(1)}m`;
}

/** Clamp/validate the live section; old files lack it and get the defaults. */
export function sanitizeLiveSettings(input: Partial<LiveSettings> | null | undefined): LiveSettings {
  const d = DEFAULT_LIVE_SETTINGS;
  const num = (v: unknown, fallback: number, min: number, max: number): number =>
    typeof v === "number" && Number.isFinite(v) ? Math.min(Math.max(v, min), max) : fallback;
  return {
    enabled: typeof input?.enabled === "boolean" ? input.enabled : d.enabled,
    subagentFadeSec: num(input?.subagentFadeSec, d.subagentFadeSec, 0, LIVE_SEC_MAX),
    trailSec: num(input?.trailSec, d.trailSec, 0, LIVE_SEC_MAX),
    intensity: Math.round(num(input?.intensity, d.intensity, 1, 5)),
    motion: sanitizeMotionMode(input?.motion),
    memory: input?.memory !== false,
    home: input?.home !== false,
    topics: input?.topics === true,
    homeSpring: num(input?.homeSpring, d.homeSpring, 0.1, 5),
    subPull: num(input?.subPull, d.subPull, 0.1, 5),
  };
}
