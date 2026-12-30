import { closeSync, constants, fstatSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ConnectionIdSchema, ToolAskAttemptSchema, ToolAskDigestSchema, ToolAskIdSchema, ToolAskStateSchema, ToolNameSchema } from "@wolfpack/protocol";
import { z } from "zod";

const EntrySchema = z.strictObject({
  id: ToolAskIdSchema,
  digest: ToolAskDigestSchema,
  connectionId: ConnectionIdSchema,
  tool: ToolNameSchema,
  thread: z.string().optional(),
  /** `filed`: not claimed. `claiming`: nothing sent. `sending`: it may have been sent, so it is never sent again. */
  phase: z.enum(["filed", "claiming", "sending", "finished"]),
  attempt: ToolAskAttemptSchema.optional(),
  outcome: z.strictObject({ state: ToolAskStateSchema, serviceError: z.boolean().optional(), reason: z.string().optional() }).optional(),
  result: z.strictObject({ text: z.string(), truncated: z.boolean() }).optional(),
  report: z.boolean().optional(),
  told: z.boolean().optional(),
});
export type LedgerEntry = z.infer<typeof EntrySchema>;

/** Finished entries stay, so a hub that offers an id again cannot get it run twice. */
const SETTLED_KEPT = 500;
const NAME = "tool-asks.json";

class ToolAskLedgerError extends Error {
  override name = "ToolAskLedgerError";
}

export const isSettled = (e: LedgerEntry) => e.phase === "finished" && !e.report && e.told === true;
const codeOf = (e: unknown) => (e as NodeJS.ErrnoException).code;

export function createToolAskLedger(den: string) {
  const path = join(den, NAME);
  const unusable = (why: string) => new ToolAskLedgerError(`${path} ${why}; no approved call can be filed or run until this is fixed`);

  function read(): LedgerEntry[] {
    let fd: number;
    try {
      fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    } catch (e) {
      if (codeOf(e) === "ENOENT") return [];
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
      const parsed = z.strictObject({ asks: z.array(EntrySchema) }).safeParse(raw);
      if (!parsed.success) throw unusable("has an unexpected shape");
      return parsed.data.asks;
    } finally {
      closeSync(fd);
    }
  }

  function write(entries: LedgerEntry[]): void {
    let settled = entries.filter(isSettled).length;
    const asks = entries.filter((e) => !isSettled(e) || settled-- <= SETTLED_KEPT);
    const tmp = `${path}.tmp`;
    try {
      rmSync(tmp, { force: true });
      const fd = openSync(tmp, "wx", 0o600);
      try {
        writeFileSync(fd, JSON.stringify({ asks }));
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(tmp, path);
      const dir = openSync(den, "r");
      try {
        fsyncSync(dir);
      } finally {
        closeSync(dir);
      }
    } catch (e) {
      throw unusable(`cannot be written (${codeOf(e)})`);
    }
  }

  return {
    read,
    get: (id: string) => read().find((e) => e.id === id),
    add(entry: LedgerEntry): void {
      write([...read(), entry]);
    },
    update(id: string, patch: Partial<LedgerEntry>): LedgerEntry {
      const entries = read();
      const at = entries.findIndex((e) => e.id === id);
      if (at < 0) throw unusable(`no longer holds ${id}`);
      const next = { ...entries[at]!, ...patch };
      entries[at] = next;
      write(entries);
      return next;
    },
  };
}
