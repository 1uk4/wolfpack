/**
 * Key-location reconciliation (03-pack.md §2). pack.yaml `keys` only says which machines SHOULD hold a key slot; local.yaml `keyRefs`
 * is the only place that names which slots THIS machine holds. On a mismatch local.yaml wins and presence shows the gap, through the
 * existing workerd entry `keys[]` (slot, present): no protocol field is added.
 *   - the pack lists this machine for a slot and local.yaml does not name it: reported `present: false` (even when the key store has a
 *     value: local.yaml wins), so the hub's pack-vs-presence comparison shows the gap.
 *   - local.yaml names a slot the pack does not list this machine for: reported as the key store has it (`unlisted` in keyGap, logged).
 * Without a local.yaml `keyRefs` the machine has not declared its keys: nothing is reconciled and presence passes through.
 */
import type { InventoryEntry, LocalFile, PackFile } from "@wolfpack/protocol";

type KeyPresence = NonNullable<InventoryEntry["keys"]>[number];
const MAX_KEYS = 16;

export interface KeyGap {
  /** Slots the pack expects on this machine that local.yaml does not name. */
  missing: string[];
  /** Slots local.yaml names that the pack does not list this machine for. */
  unlisted: string[];
}

export function keyGap(pack: PackFile | undefined, local: LocalFile | undefined): KeyGap {
  const refs = local?.keyRefs;
  if (!pack || !local || !refs) return { missing: [], unlisted: [] };
  const expected = Object.entries(pack.keys)
    .filter(([, v]) => v.machines.includes(local.machine))
    .map(([slot]) => slot);
  return { missing: expected.filter((s) => !(s in refs)), unlisted: Object.keys(refs).filter((s) => !expected.includes(s)) };
}

export function reconcileKeys(presence: InventoryEntry["keys"], pack: PackFile | undefined, local: LocalFile | undefined): InventoryEntry["keys"] {
  const gap = keyGap(pack, local);
  if (!gap.missing.length) return presence;
  const out = (presence ?? []).map((k): KeyPresence => (gap.missing.includes(k.slot) ? { slot: k.slot, present: false } : k));
  for (const slot of gap.missing) if (!out.some((k) => k.slot === slot)) out.push({ slot, present: false });
  return out.slice(0, MAX_KEYS);
}
