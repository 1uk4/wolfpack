import type { AnyThreadSummary } from "@wolfpack/protocol";
import { sumAttention, type Attention } from "../../thread/attention";
import { wolfLink, type MachineUpdate } from "../../thread/thread-state";
import type { Entry, Group } from "./groups";

export const failedOf = (kids: readonly AnyThreadSummary[]) => ({ failed: kids.filter((k) => k.state === "failed").length });

/** Everything waiting below a wolf, folded or not; the home row's own needs-you counts too. */
export function wolfAttention(
  group: Group | undefined,
  wolf: { online: boolean; update?: MachineUpdate | undefined } | undefined,
  needs: (t: AnyThreadSummary) => boolean,
): Attention {
  const rows: Entry[] = group?.rows ?? [];
  const offline = wolf && wolfLink(wolf, Date.now()) === "offline" ? 1 : 0;
  return sumAttention([...rows.flatMap((r) => [{ needsYou: needs(r.t) ? 1 : 0 }, failedOf(r.kids)]), { offline }]);
}
