/**
 * What a pack change does to one wolf (03-pack.md §2 "What restarts"). A table, not branches: each row names a pack key, what it does
 * (`live` = applies live or at the next thread, restarts nothing; `restart` = restarts the affected wolf only) and how to read that
 * key's value for one wolf. Adding a key is adding a row. A wolf is "affected" when the value a row picks for it differs between the
 * previous and the new revision, so a pack-level key (devices, channels, a plugin's source) only touches the wolves it reaches.
 */
import type { PackFile, PackWolf } from "@wolfpack/protocol";

type ChangeEffect = "live" | "restart";

export interface ChangeRule {
  key: string;
  effect: ChangeEffect;
  /** The value this key contributes for one wolf. Compared by JSON equality between revisions. */
  pick(pack: PackFile, wolf: PackWolf): unknown;
}

export const CHANGE_RULES: readonly ChangeRule[] = [
  // Live: nothing restarts. (Pairing a phone changes `devices`.)
  { key: "devices", effect: "live", pick: (p) => p.devices },
  { key: "budget", effect: "live", pick: (_p, w) => w.budget },
  { key: "channels", effect: "live", pick: (p) => p.channels },
  // Restart the affected wolf only.
  { key: "models", effect: "restart", pick: (p, w) => [p.models, w.models, w.tiers] },
  { key: "plugins", effect: "restart", pick: (p, w) => w.plugins.map((id) => [id, p.plugins[id]]) },
  { key: "runtime", effect: "restart", pick: (_p, w) => w.runtime },
  { key: "persona", effect: "restart", pick: (_p, w) => w.persona },
  // Other keys that end up in the generated wolf.yaml: read at start, so a change restarts that wolf.
  // Roles decide the generated `workspaces:` list (F6-2 replaced `reads`), so a role change restarts the wolf.
  { key: "roles", effect: "restart", pick: (_p, w) => w.roles },
  { key: "tools", effect: "restart", pick: (_p, w) => w.tools },
];

/** Pack wolf keys that no rule needs: where a wolf runs and whether it exists are handled by the caller. */
export const UNCLASSIFIED_WOLF_KEYS: readonly string[] = ["machine", "status"];

export interface WolfChange {
  /** Rule keys whose value changed and restart nothing. */
  live: string[];
  /** Rule keys whose value changed and restart this wolf. */
  restart: string[];
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Per wolf (those in `wolves`, present in both revisions), which keys changed. A wolf absent from `prev` has no previous run to restart: it is not listed. */
export function classifyPackChange(
  prev: PackFile,
  next: PackFile,
  wolves: readonly string[],
  rules: readonly ChangeRule[] = CHANGE_RULES,
): Map<string, WolfChange> {
  const out = new Map<string, WolfChange>();
  for (const name of wolves) {
    const a = prev.wolves[name];
    const b = next.wolves[name];
    if (!a || !b) continue;
    const change: WolfChange = { live: [], restart: [] };
    for (const r of rules) {
      if (same(r.pick(prev, a), r.pick(next, b))) continue;
      (r.effect === "restart" ? change.restart : change.live).push(r.key);
    }
    out.set(name, change);
  }
  return out;
}
