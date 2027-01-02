import { randomUUID } from "node:crypto";
import { canonicalJson, type Statement } from "@wolfpack/protocol/helper";
import type { Accepted, Wish } from "./helper-changes.js";
import type { HelperRecord } from "./helper-store.js";

export const LIFETIME = 24 * 60 * 60_000;
const BLOCKS_LIMIT = 200;

export type BlockList = Extract<Statement["change"], { kind: "blocks" }>["blocks"];

export function wantBlocks(record: HelperRecord, list: BlockList, now: number): void {
  if (record.wantedBlocks && same(record.wantedBlocks, list)) return;
  record.wantedBlocks = list;
  askBlocksAgain(record, now);
}

export function askBlocksAgain(record: HelperRecord, now: number): void {
  record.wantedAt = now;
  delete record.refusedBlocks;
}

export const covers = (block: BlockList[number], old: BlockList[number]) =>
  block.service === old.service && (block.tool === undefined || block.tool === old.tool);
const coversAll = (list: BlockList, old: BlockList) => old.every((o) => list.some((b) => covers(b, o)));
const unique = (list: BlockList) => [...new Map(list.map((b) => [canonicalJson(b), b])).values()];
const same = (a: BlockList, b: BlockList) => canonicalJson(a.map(canonicalJson).sort()) === canonicalJson(b.map(canonicalJson).sort());

export function takeBlocksWish(record: HelperRecord, now: number): Wish | undefined {
  const wanted = record.wantedBlocks;
  const user = record.wolves[0]?.user;
  if (!wanted || !user) return undefined;
  const blocksOf = (entries: Accepted[]) => entries.flatMap((w) => (w.change.kind === "blocks" ? [w.change.blocks] : []));
  const waiting = blocksOf(record.waiting);
  const unheard = blocksOf(record.unknown);
  // With what may have been taken unheard, so it never reads as a widening there; new blocks past the limit wait for the saved list.
  const union = unique([...record.blocks, ...unheard.flat(), ...wanted]).slice(0, BLOCKS_LIMIT);
  const fitting = wanted.filter((w) => coversAll(union, [w]));
  // Sent even when it equals what was acknowledged: an unblock may still be confirmed, or may have been.
  const narrow = !coversAll(record.blocks, fitting) || [...waiting, ...unheard].some((list) => !coversAll(list, fitting));
  delete record.blocksStuck;
  const wish = (blocks: BlockList, narrow: boolean): Wish | undefined => {
    const refused = record.refusedBlocks;
    const list = canonicalJson(blocks);
    if (refused?.list === list && !(refused.retryAt !== undefined && refused.retryAt <= now)) return undefined;
    if (waiting.some((other) => same(other, blocks))) return undefined;
    const at = narrow ? now : (record.wantedAt ?? now);
    if (narrow || at + LIFETIME > now) return { changeId: `ch-${randomUUID()}`, user, change: { kind: "blocks", blocks }, deviceId: "hub", narrow, at };
    record.refusedBlocks = { list, code: "expired" };
    return undefined;
  };
  if (narrow) return wish(union, true);
  return same(wanted, record.blocks) ? undefined : wish(wanted, false);
}

export const outstanding = (record: HelperRecord) => [...record.wishes, ...(record.flight ? [record.flight] : []), ...record.waiting, ...record.unknown];

export function outstandingBlocks(record: HelperRecord): { added: BlockList; removed: BlockList; failed: boolean } {
  const wanted = record.wantedBlocks ?? record.blocks;
  const lists = [record.blocks, ...outstanding(record).flatMap((e) => (e.change.kind === "blocks" ? [e.change.blocks] : []))];
  return {
    added: [...wanted.filter((w) => lists.some((list) => !coversAll(list, [w]))), ...((record.blocksSkipped ?? []) as BlockList)],
    removed: unique(lists.flat()).filter((b) => !coversAll(wanted, [b])),
    failed: record.refusedBlocks !== undefined || record.blocksStuck === true || record.blocksSkipped !== undefined,
  };
}
