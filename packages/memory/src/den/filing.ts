/**
 * Filing by focus (F9c, doc 08 §8): which place a den topic belongs to.
 * Derived in code from the source observations, never chosen by the model.
 */
import type { Observation } from "../ledger/types.js";
import { isValidWorkspaceName, type Place } from "./layout.js";

type Source = Pick<Observation, "domain" | "focus">;

/**
 * - no sources, or any source without focus: the existing place, else the inbox
 * - every source domain is "pack" (reserved): pack
 * - exactly one distinct valid focus workspace: that workspace; an existing workspace placement is never moved
 *   (inbox to workspace is the only automatic move)
 * - otherwise (mixed or invalid): the existing place, else the inbox
 */
export function placeFor(sources: readonly Source[], existing?: Place): Place {
  const keep: Place = existing ?? { kind: "inbox" };
  if (sources.length === 0) return keep;
  // Pack-domain notes are the pack's own and carry no focus, so this check comes before the focus ones.
  // An existing workspace placement is never moved, not even to pack.
  if (sources.every((s) => s.domain === "pack")) {
    return !existing || existing.kind === "pack" || existing.kind === "inbox" ? { kind: "pack" } : keep;
  }
  if (sources.some((s) => !s.focus)) return keep;
  const names = new Set(sources.map((s) => s.focus!.workspace));
  if (names.size !== 1) return keep;
  const workspace = [...names][0]!;
  if (!isValidWorkspaceName(workspace)) return keep;
  if (existing && existing.kind !== "inbox") return existing; // workspace and pack stay where they are
  return { kind: "workspace", workspace };
}
