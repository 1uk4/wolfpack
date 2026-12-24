import type { MotionMode } from "./motion-mode";
/**
 * THE ONE TUNING TABLE for the den, the wolf states and the feature rings (work-wolfpack-LX5JYDd, work-wolfpack-1Djd6IR).
 * Defaults are the owner's concept (frames/polish: p-den and p-rings). Lengths marked "ref px" scale with the overlay's zoom factor `m`.
 */
export interface LiveTuning {
  /** Seconds a wolf (or a feature group's chat pull) takes for a trip: the concept's pace slider (8-60). */
  paceSec: number;
  /** A wolf goes home this long after its last event, or after the idle one once its thread is idle and the turn has ended (seconds). */
  returnAfterEventSec: number;
  returnAfterIdleSec: number;
  /** The den tether strengthens over this long once the wolf has settled (seconds). */
  lingerRampSec: number;
  /** Speed cap of a wolf's trip (ref px per second, on the eased path's peak). */
  maxWolfSpeedPx: number;
  /** Resting orbit: radius (ref px), extra radius for an offline wolf, angular speed (rad/s), breathing amplitude (ref px) and rate (rad/s). */
  restRadiusPx: number;
  /** Wolf force model (live-den orbitTarget): weights of the Home spring and of the thread and focus pulls (the sub-agent pull is `subPull` below); the ring (ref px) memory items orbit Home on; most items shown. */
  homeSpring: number;
  threadPull: number;
  focusPull: number;
  kbRingPx: number;
  kbMaxItems: number;
  restOfflineExtraPx: number;
  restOrbitRadPerSec: number;
  restBreathPx: number;
  restBreathRadPerSec: number;
  /** Floating wolves: the weight of each link's pull (the Den, a feature wolf, a sub-agent, a recently touched graph node; a feature wolf's own work node), the spring rate (1/s, critically damped) and the least distance (ref px) kept from the den and between wolves. */
  pullDen: number;
  pullFeature: number;
  pullSub: number;
  pullTarget: number;
  pullWorkNode: number;
  floatOmega: number;
  keepDenPx: number;
  keepApartPx: number;
  /** The den disc (ref px). */
  denRadiusPx: number;
  /** Chat pull: the share of the way to the target the whole group is drawn (pull x reach), held for holdMul x pace. */
  chatPull: number;
  chatReach: number;
  chatHoldMul: number;
  /** Sub-agent pull: the share of the way the sub-agent itself stretches (pull x stretch, from its icon), and how long. */
  subPull: number;
  subStretch: number;
  subHoldMul: number;
  /** While a sub-agent acts the group drifts only this share of the way (x subPull), for groupHoldMul x pace. */
  subGroupDrift: number;
  subGroupHoldMul: number;
  /** Spring rates (1/s at pace 1: divided by the pace): the group's, the sub-agent's elastic tether, and the tether's damping ratio. */
  groupSpring: number;
  subSpring: number;
  subDamping: number;
  /** Avatar badges (screen px, constant at any zoom): diameter of the home wolf and the feature thread on desktop and phone, the gap and stroke of the state ring hugging it, the working arc (degrees) and its turn time (s). */
  homePx: number;
  homePhonePx: number;
  featurePx: number;
  featurePhonePx: number;
  /** Sub-agent badge diameter (screen px) on desktop and phone. */
  subPx: number;
  subPhonePx: number;
  /** The home wolf's soft glow blur (px) and a feature thread's fill opacity. */
  homeGlowPx: number;
  featureFillAlpha: number;
  ringGapPx: number;
  ringStrokePx: number;
  arcDeg: number;
  arcTurnSec: number;
  /** A wolf parks this many screen px (beyond badge + node radius) from its target. */
  parkGapPx: number;
  /** Seconds one revolution of a feature's sub-agents round its badge takes (all of them turn together, evenly spaced). */
  orbitSec: number;
  /** Soft-body repulsion between live badges: contact gap (screen px), long-range reach (x contact distance, force zero beyond), bounce restitution, velocity damping (1/s), mass per kind. */
  repelGapPx: number;
  repelRangeMul: number;
  repelPush: number;
  restitution: number;
  repelDamping: number;
  massHome: number;
  massFeature: number;
  massSub: number;
  /** Spring (1/s) pulling a repelled badge back to its place (a sub-agent's tether is stiffer) and the most a sub-agent may be pushed off its orbit (screen px). */
  repelRelax: number;
  repelSubRelax: number;
  repelSubMaxPx: number;
  /** Workspace bubble pull: the share of the way to its working wolves' centroid a bubble drifts, and the ease time constant (s). */
  wsPull: number;
  wsEaseSec: number;
}

export const LIVE_TUNING: LiveTuning = {
  wsPull: 0.25,
  wsEaseSec: 1.4,
  paceSec: 30,
  returnAfterEventSec: 180,
  returnAfterIdleSec: 45,
  lingerRampSec: 45,
  maxWolfSpeedPx: 900,
  restRadiusPx: 84,
  homeSpring: 1,
  threadPull: 0.5,
  focusPull: 0.5,
  kbRingPx: 40,
  kbMaxItems: 6,
  restOfflineExtraPx: 12,
  restOrbitRadPerSec: 0.05,
  restBreathPx: 5,
  restBreathRadPerSec: 1.2,
  pullDen: 1,
  pullFeature: 0.5,
  pullSub: 0.5,
  pullTarget: 0.5,
  pullWorkNode: 4,
  floatOmega: 1.4,
  keepDenPx: 60,
  keepApartPx: 40,
  denRadiusPx: 20,
  chatPull: 0.7,
  chatReach: 0.8,
  chatHoldMul: 1.1,
  subPull: 0.6,
  subStretch: 0.9,
  subHoldMul: 0.21,
  subGroupDrift: 0.07,
  subGroupHoldMul: 0.24,
  groupSpring: 6,
  subSpring: 18,
  subDamping: 2.2,
  homePx: 34,
  homePhonePx: 38,
  featurePx: 24,
  featurePhonePx: 28,
  subPx: 14,
  subPhonePx: 16,
  homeGlowPx: 8,
  featureFillAlpha: 0.55,
  ringGapPx: 3,
  ringStrokePx: 2.5,
  arcDeg: 90,
  arcTurnSec: 4,
  parkGapPx: 10,
  orbitSec: 14,
  repelGapPx: 6,
  repelRangeMul: 2.5,
  repelPush: 120,
  restitution: 0.4,
  repelDamping: 5,
  massHome: 4,
  massFeature: 2,
  massSub: 1,
  repelRelax: 1.5,
  repelSubRelax: 12,
  repelSubMaxPx: 22,
};

export interface OverlaySettings {
  enabled: boolean;
  intensity: number;
  trailSec: number;
  subagentFadeSec: number;
  motion: MotionMode;
  memory: boolean;
  home: boolean;
  homeSpring: number;
  subPull: number;
}
export const LIVE_DEFAULTS: OverlaySettings = {
  enabled: true,
  intensity: 1,
  trailSec: 15,
  subagentFadeSec: 15,
  motion: "on",
  memory: true,
  home: true,
  homeSpring: 1,
  subPull: 1,
};

/** `settings.live ?? defaults`, typed loosely so it works before and after the settings panel gains the field. */
export function liveSettingsOf(settings: unknown): OverlaySettings {
  const l = (settings as { live?: Partial<OverlaySettings> } | null | undefined)?.live ?? {};
  const num = (v: unknown, d: number, lo: number, hi: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
  return {
    enabled: typeof l.enabled === "boolean" ? l.enabled : LIVE_DEFAULTS.enabled,
    intensity: num(l.intensity, LIVE_DEFAULTS.intensity, 1, 5),
    trailSec: num(l.trailSec, LIVE_DEFAULTS.trailSec, 0, 300),
    subagentFadeSec: num(l.subagentFadeSec, LIVE_DEFAULTS.subagentFadeSec, 0, 300),
    motion: l.motion === "off" ? "off" : "on",
    memory: l.memory !== false,
    home: l.home !== false,
    homeSpring: num(l.homeSpring, LIVE_DEFAULTS.homeSpring, 0.1, 5),
    subPull: num(l.subPull, LIVE_DEFAULTS.subPull, 0.1, 5),
  };
}
