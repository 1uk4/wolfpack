import type { AnyThreadSummary } from "@wolfpack/protocol";
import { sumAttention, type Attention } from "../../thread/attention";
import { wolfLink } from "../../thread/thread-state";
import type { FrameWolf } from "../frame-data";
import type { Entry, Group } from "./groups";

export const failedOf = (kids: readonly AnyThreadSummary[]) => ({ failed: kids.filter((k) => k.state === "failed").length });

export function wolfAttention(
  group: Group | undefined,
  wolf: FrameWolf | undefined,
  needs: (t: AnyThreadSummary) => boolean,
  errored: (t: AnyThreadSummary) => boolean = () => false,
): Attention {
  const rows: Entry[] = group?.rows ?? [];
  const offline = wolf && wolfLink(wolf, Date.now()) === "offline" ? 1 : 0;
  return sumAttention([...rows.flatMap((r) => [{ needsYou: needs(r.t) ? 1 : 0, errored: errored(r.t) ? 1 : 0 }, failedOf(r.kids)]), { offline }]);
}
