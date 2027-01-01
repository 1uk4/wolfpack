import { closeSync, constants, fstatSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ConnectionIdSchema, ToolAskAttemptSchema, ToolAskDigestSchema, ToolAskIdSchema, ToolAskStateSchema, ToolNameSchema } from "@wolfpack/protocol";
import { z } from "zod";
import type { ConnectionsFolder } from "./folder.js";

const EntrySchema = z.strictObject({
  id: ToolAskIdSchema,
  digest: ToolAskDigestSchema,
  connectionId: ConnectionIdSchema,
  tool: ToolNameSchema,
  thread: z.string().optional(),
  also: z.array(z.string()).optional(),
  /** `filed`: not claimed. `claiming`: nothing sent. `sending`: it may have been sent, so it is never sent again. */
  phase: z.enum(["filed", "claiming", "sending", "finished"]),
  attempt: ToolAskAttemptSchema.optional(),
  outcome: z.strictObject({ state: ToolAskStateSchema, serviceError: z.boolean().optional(), reason: z.string().optional() }).optional(),
  result: z.strictObject({ text: z.string(), truncated: z.boolean() }).optional(),
  report: z.boolean().optional(),
  told: z.boolean().optional(),
});
export type LedgerEntry = z.infer<typeof EntrySchema>;

const IntentSchema = z.strictObject({
  digest: ToolAskDigestSchema,
  connectionId: ConnectionIdSchema,
  tool: ToolNameSchema,
  thread: z.string().optional(),
  at: z.number(),
  answered: z.boolean().optional(),
});
export type FilingIntent = z.infer<typeof IntentSchema>;
const FileSchema = z.strictObject({ asks: z.array(EntrySchema), intents: z.array(IntentSchema) });
type Contents = z.infer<typeof FileSchema>;

/** Finished entries stay, so a hub that offers an id again cannot get it run twice. */
const SETTLED_KEPT = 500;
const NAME = "tool-asks.json";

class ToolAskLedgerError extends Error {
  override name = "ToolAskLedgerError";
}

export const isSettled = (e: LedgerEntry) => e.phase === "finished" && !e.report && e.told === true;
const codeOf = (e: unknown) => (e as NodeJS.ErrnoException).code;

function syncDir(path: string): void {
  const fd = openSync(path, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export type ToolAskLedger = ReturnType<typeof createToolAskLedger>;

/** One engine per ledger, one ledger per wolf or user. It is durable, and throws when corrupt rather than read as empty. */
export function createToolAskLedger(folder: ConnectionsFolder) {
  const dir = folder.path;
  const path = join(dir, NAME);
  const unusable = (why: string) => new ToolAskLedgerError(`${path} ${why}; no approved call can be filed or run until this is fixed`);

  function load(): Contents {
    let fd: number;
    try {
      fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    } catch (e) {
      if (codeOf(e) === "ENOENT") return { asks: [], intents: [] };
      throw unusable(`cannot be opened (${codeOf(e)})`);
    }
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.mode & 0o077 || (process.getuid && stat.uid !== process.getuid())) throw unusable("is not a private file of this user");
      let raw: unknown;
      try {
        raw = JSON.parse(readFileSync(fd, "utf8"));
      } catch {
        throw unusable("is not readable JSON");
      }
      const parsed = FileSchema.safeParse(raw);
      if (!parsed.success) throw unusable("has an unexpected shape");
      return parsed.data;
    } finally {
      closeSync(fd);
    }
  }

  function write({ asks: entries, intents }: Contents): void {
    let settled = entries.filter(isSettled).length;
    const asks = entries.filter((e) => !isSettled(e) || settled-- <= SETTLED_KEPT);
    const tmp = `${path}.tmp`;
    try {
      folder.keepHere();
      try {
        mkdirSync(dir, { mode: 0o700 });
        syncDir(dirname(dir));
      } catch (e) {
        if (codeOf(e) !== "EEXIST") throw e;
      }
      rmSync(tmp, { force: true });
      folder.assertKeptHere();
      const fd = openSync(tmp, "wx", 0o600);
      try {
        writeFileSync(fd, JSON.stringify({ asks, intents }));
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(tmp, path);
      syncDir(dir);
    } catch (e) {
      throw unusable(`cannot be written (${codeOf(e) ?? (e as Error).message})`);
    }
  }

  const read = () => load().asks;
  // One intent per call and thread: another thread filing the same call must not drop the first one's record.
  const without = (intents: FilingIntent[], digest: string, thread: string | undefined) => intents.filter((i) => i.digest !== digest || i.thread !== thread);

  return {
    read,
    get: (id: string) => read().find((e) => e.id === id),
    intents: () => load().intents,
    intend(intent: FilingIntent): void {
      const { asks, intents } = load();
      write({ asks, intents: [...without(intents, intent.digest, intent.thread), intent] });
    },
    forget(digest: string, thread: string | undefined): void {
      const { asks, intents } = load();
      write({ asks, intents: without(intents, digest, thread) });
    },
    add(entry: LedgerEntry): void {
      const { asks, intents } = load();
      write({ asks: asks.some((e) => e.id === entry.id) ? asks : [...asks, entry], intents: without(intents, entry.digest, entry.thread) });
    },
    update(id: string, patch: Partial<LedgerEntry>): LedgerEntry {
      const { asks, intents } = load();
      const at = asks.findIndex((e) => e.id === id);
      if (at < 0) throw unusable(`no longer holds ${id}`);
      const next = { ...asks[at]!, ...patch };
      asks[at] = next;
      write({ asks, intents });
      return next;
    },
  };
}
