// The composer's per-thread controls: model tier and autonomy level. A change shows at once and is written through `update`;
// if the wolf refuses, only the field that change touched goes back, and only if nothing newer has set it since.
import { autonomyOf, type ThreadAutonomy, type ThreadSettingsPatch, type ThreadSettingsWire } from "@wolfpack/protocol";

/** The settings a thread row carries (an older wolfd sends `autoShip` only), as values with the level resolved. */
export function settingsValuesOf(wire: ThreadSettingsWire): SettingsValues {
  return { tier: wire.tier, autonomy: autonomyOf(wire), ...(wire.steer !== undefined ? { steer: wire.steer } : {}) };
}

/** The write: the level plus the legacy boolean. A strict older peer rejects the unknown `autonomy` key (400 "Unrecognized key"); `change` then retries with the boolean only. */
const isUnknownKey = (e: unknown) => e instanceof Error && /unrecognized key/i.test(e.message);
/** What an older peer can store: the boolean only, so hands-off falls back to auto-ship. */
const legacyOnly = ({ autonomy, ...rest }: ThreadSettingsPatch): ThreadSettingsPatch => ({ ...rest, ...(autonomy ? { autoShip: autonomy !== "ask" } : {}) });
const NEEDS_UPDATE = "The hub or wolf is too old for Hands-off, so this thread is on Auto-ship. Update it to use Hands-off.";
const withLegacyAutoShip = (patch: ThreadSettingsPatch): ThreadSettingsPatch => (patch.autonomy ? { ...patch, autoShip: patch.autonomy !== "ask" } : patch);

/** The three Thread Autonomy levels, in the order the segmented control shows them. */
export const AUTONOMY_LEVELS: { id: ThreadAutonomy; label: string }[] = [
  { id: "ask", label: "Ask me" },
  { id: "auto-ship", label: "Auto-ship" },
  { id: "hands-off", label: "Hands-off" },
];

/** The one-line explanation under the control. Hands-off names the branch its PRs merge into (never stable). */
/** Levels offered for a thread: the home thread has no feature close-out, so no Hands-off. */
export const autonomyLevelsFor = (kind: string | undefined) => (kind === "home" ? AUTONOMY_LEVELS.filter((l) => l.id !== "hands-off") : AUTONOMY_LEVELS);

export function autonomyNote(level: ThreadAutonomy, mergeTarget?: string): string {
  if (level === "ask") return "Every task ship is confirmed on a card.";
  if (level === "auto-ship") return "Tasks ship without a card; PRs wait for you.";
  return `Tasks ship automatically, and the thread merges its own PRs into ${mergeTarget ?? "its merge target"} on green CI. Never into stable.`;
}

export interface SettingsValues {
  tier: "main" | "smart" | "fast";
  autonomy: ThreadAutonomy;
  /** false: a message sent while the wolf works queues instead of steering. Absent = on. */
  steer?: boolean;
}
export interface SettingsState extends SettingsValues {
  error: string | null;
}
type Field = keyof SettingsValues;

export interface ThreadSettings {
  get(): SettingsState;
  subscribe(fn: () => void): () => void;
  /** Applies `patch` now, then writes it. Resolves when the write settled (it never rejects). */
  change(patch: Partial<SettingsValues>): Promise<void>;
  /** The server's settings arrived (the thread snapshot): fields with a write in flight keep their shown value. */
  adopt(server: SettingsValues): void;
}

export function createThreadSettings(initial: SettingsValues, update: (patch: ThreadSettingsPatch) => Promise<unknown>): ThreadSettings {
  let state: SettingsState = { ...initial, error: null };
  const listeners = new Set<() => void>();
  /** How many writes are in flight per field, and which write set it last. */
  const inflight: Record<Field, number> = { tier: 0, autonomy: 0, steer: 0 };
  const lastWrite: Record<Field, number> = { tier: 0, autonomy: 0, steer: 0 };
  let seq = 0;
  const set = (next: SettingsState) => {
    state = next;
    for (const fn of [...listeners]) fn();
  };
  return {
    get: () => state,
    subscribe(fn) {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    async change(patch) {
      const id = ++seq;
      const fields = Object.keys(patch) as Field[];
      const before: Partial<SettingsValues> = {};
      for (const f of fields) {
        (before as Record<Field, unknown>)[f] = state[f];
        inflight[f]++;
        lastWrite[f] = id;
      }
      set({ ...state, ...patch, error: null });
      try {
        try {
          await update(withLegacyAutoShip(patch));
        } catch (e) {
          if (!patch.autonomy || !isUnknownKey(e)) throw e;
          await update(legacyOnly(patch));
          if (patch.autonomy === "hands-off" && lastWrite.autonomy === id) set({ ...state, autonomy: "auto-ship", error: NEEDS_UPDATE });
        }
      } catch (e) {
        const back: Partial<SettingsValues> = {};
        for (const f of fields) if (lastWrite[f] === id) (back as Record<Field, unknown>)[f] = before[f];
        set({ ...state, ...back, error: e instanceof Error && e.message ? e.message : "Could not save the setting" });
      } finally {
        for (const f of fields) inflight[f]--;
      }
    },
    adopt(server) {
      const next = { ...state };
      for (const f of ["tier", "autonomy", "steer"] as Field[])
        if (inflight[f] === 0 && (f !== "steer" || server.steer !== undefined)) (next as Record<Field, unknown>)[f] = server[f];
      set(next);
    },
  };
}

/** One controller per thread, shared by the page and the bar (TH-15.3). */
export function sharedThreadSettings(id: string, initial: SettingsValues, update: (patch: ThreadSettingsPatch) => Promise<unknown>): ThreadSettings {
  let held = shared.get(id);
  if (!held) shared.set(id, (held = createThreadSettings(initial, update)));
  else held.adopt(initial);
  return held;
}
const shared = new Map<string, ThreadSettings>();

/** The shared controller of a thread if one exists (the Steer switch and the send path read the same state). */
export function peekSharedThreadSettings(id: string): ThreadSettings | undefined {
  return shared.get(id);
}
