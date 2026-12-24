// Pure: the quiet notice a running turn shows when nothing is arriving. No I/O, no React.
import type { WatchState } from "../api";

/** The link must be down this long before the notice shows: no flicker on page load or a brief reconnect. */
export const LINK_GRACE_MS = 3_000;

/** No stream event for this long while a turn runs: show a notice. */
export const QUIET_AFTER_MS = 10_000;

export type StallKind = "none" | "quiet" | "tool" | "link" | "compacting";
export interface StallState {
  kind: StallKind;
  text: string;
}

export interface StallInput {
  /** Epoch ms of the last stream event (or the turn start). */
  lastEventAt: number;
  now: number;
  /** A tool call that has started and not ended. */
  inflightTool: { name: string; startedAt: number } | null;
  connection: WatchState;
  running: boolean;
  /** Epoch ms since the connection stopped being live; null while live. */
  connectionSince: number | null;
  /** The wolf is summarising its context (thread context `compacting`); it can run with no turn. */
  compacting?: boolean;
}

const NONE: StallState = { kind: "none", text: "" };

function span(ms: number): string {
  const s = Math.floor(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min`;
}

/** A dropped link beats compacting, which beats a quiet stream; nothing once the turn is over. Errors (wolfd's "Turn stalled…") are shown by the page's error banner, not here. */
export function stallState(i: StallInput): StallState {
  const down = i.connection === "reconnecting" || i.connection === "offline";
  const linkLost = down && i.connectionSince !== null && i.now - i.connectionSince >= LINK_GRACE_MS;
  if ((i.running || i.compacting) && linkLost) return { kind: "link", text: "Connection to the wolf lost. Reconnecting…" };
  if (i.compacting && !down) return { kind: "compacting", text: "Compacting…" };
  if (!i.running) return NONE;
  if (down) return NONE;
  const quiet = i.now - i.lastEventAt;
  if (quiet < QUIET_AFTER_MS) return NONE;
  if (i.inflightTool) return { kind: "tool", text: `${i.inflightTool.name} running ${span(i.now - i.inflightTool.startedAt)}` };
  return { kind: "quiet", text: `No updates for ${span(quiet)}` };
}
