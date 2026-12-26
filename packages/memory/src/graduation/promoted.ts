/**
 * The items this wolf already handed to the promote pass after their graduation (F9d, decision 0088). Two routes tell the wolf an item graduated:
 * the live `work.graduated` event and the hub's deferred `graduation.promote` command (an approval that came while this machine was away).
 * Both claim the item here first; the second claim of the same item says "already", so the promote pass never runs twice for one graduation.
 *
 * Stored in `<den>/wolfd/graduation-promoted.json` as `{v:1, ids:[...]}` (oldest first, capped), written atomically. A claim is persisted before
 * the promote starts: a crash between the two means no promote for that item (the daily promote pass still files the topics), never two.
 */
import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "../pool/atomic-write.js";

const CAP = 2000;

export interface PromotedLedger {
  /** true when the item was not yet handled (now it is); false when an earlier claim exists. */
  claim(itemId: string): Promise<boolean>;
}

export function createPromotedLedger(den: string): PromotedLedger {
  const file = join(den, "wolfd", "graduation-promoted.json");
  let ids: string[] | undefined;
  let chain: Promise<unknown> = Promise.resolve();
  const load = async (): Promise<string[]> => {
    if (ids) return ids;
    try {
      const raw = JSON.parse(await readFile(file, "utf8")) as { ids?: unknown };
      ids = Array.isArray(raw.ids) ? raw.ids.filter((x): x is string => typeof x === "string") : [];
    } catch (e) {
      // A missing file is the first run. A corrupt one starts a fresh ledger: the worst case is one repeated promote, which the pass tolerates.
      if ((e as NodeJS.ErrnoException).code !== "ENOENT")
        console.error(`[wolfd] graduation-promoted ledger unreadable, starting empty: ${(e as Error).message}`);
      ids = [];
    }
    return ids;
  };
  return {
    claim(itemId) {
      const run = chain.then(async () => {
        const list = await load();
        if (list.includes(itemId)) return false;
        const next = [...list, itemId].slice(-CAP);
        await mkdir(dirname(file), { recursive: true });
        await writeFileAtomic(file, JSON.stringify({ v: 1, ids: next }));
        ids = next; // memory follows disk: a failed write leaves the item unclaimed
        return true;
      });
      chain = run.catch(() => undefined);
      return run;
    },
  };
}
