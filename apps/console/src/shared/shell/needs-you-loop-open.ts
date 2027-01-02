// Where a loop entry's notification leads: the run's thread, else the Loops page (its detail is picked there; it has no address of its own).
import type { NeedsYouItem } from "@wolfpack/protocol";
import { itemHref } from "./needs-you-model";

const LOOPS_PAGE = "#/loops";

export const loopHref = (item: NeedsYouItem): string => (item.threadId ? `#/threads?id=${encodeURIComponent(item.threadId)}` : LOOPS_PAGE);

export const addressOf = (item: NeedsYouItem, systems: Parameters<typeof itemHref>[1], hidden: Parameters<typeof itemHref>[2]): string | null =>
  item.kind === "loop" ? loopHref(item) : itemHref(item, systems, hidden);
